import { lstat } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { isWithin } from "../config/workspace.js";
import { ENDPOINTS, KIND, STATUS } from "./operations.js";
import { ownsTracking, readTracking } from "./tracking.js";

/**
 * @typedef {object} CleanupContext
 * @property {{request: Function}} client
 * @property {{bookId: number, pages: object[], chapters: object[]}} inventory
 *   The target book, from loadBookInventory. Deleted items are removed from it.
 * @property {number} [chapterId] Set for a chapter target.
 * @property {string|false} repoTag
 * @property {Set<string>} activeIds Stable IDs that files of this run still use.
 * @property {{workspace: string, root: string, targetPaths: string[]}} scope
 *   The workspace, the target path and the paths of all targets.
 * @property {(operation: object, write: () => Promise<unknown>) => Promise<unknown>} perform
 * @property {(message: string) => void} warn
 */

/**
 * Checks that a source tag holds a normalized path inside the repository.
 *
 * The tag can be edited in BookStack, so an absolute, non-normalized,
 * parent-relative or Windows path never counts as a missing file.
 * @param {string} source
 */
function isRepositoryPath(source) {
    return (
        !posix.isAbsolute(source) &&
        posix.normalize(source) === source &&
        !source.startsWith("../") &&
        !source.includes("\\") &&
        !/^[a-z]:/i.test(source)
    );
}

async function pathExists(path) {
    try {
        await lstat(path);
        return true;
    } catch (error) {
        if (error.code === "ENOENT") {
            return false;
        }
        throw error;
    }
}

/**
 * Checks whether a source path belongs to this target and no longer exists.
 * A path under a nested target belongs to that target, which cleans it up.
 * @param {string} source
 * @param {CleanupContext["scope"]} scope
 */
async function sourceIsMissing(source, { workspace, root, targetPaths }) {
    if (!isRepositoryPath(source)) {
        return false;
    }
    const path = resolve(workspace, source);
    const inNestedTarget = targetPaths.some(
        (target) =>
            target !== root && isWithin(root, target) && isWithin(target, path),
    );
    return isWithin(root, path) && !inNestedTarget && !(await pathExists(path));
}

/**
 * Checks whether this repository tracks a page or chapter whose source is
 * gone and whose stable ID no file of this run uses.
 * @param {object} entity
 * @param {CleanupContext} context
 */
async function isOrphan(entity, { repoTag, activeIds, scope }) {
    const tracking = readTracking(entity);
    return (
        Number.isSafeInteger(entity.id) &&
        ownsTracking(tracking, repoTag) &&
        !activeIds.has(tracking.id) &&
        (await sourceIsMissing(tracking.source, scope))
    );
}

/**
 * Reads a page or chapter again right before deleting it.
 *
 * It may have been moved or retagged since the inventory was loaded, so the
 * current version is returned only if it is still an orphan in the target
 * book.
 * @param {CleanupContext} context
 * @param {string} kind `KIND.page` or `KIND.chapter`.
 * @param {object} entity
 */
async function reloadOrphan(context, kind, entity) {
    const { client, inventory } = context;
    const current = await client.request(
        "GET",
        `${ENDPOINTS[kind]}/${entity.id}`,
    );
    const inBook =
        current?.id === entity.id && current.book_id === inventory.bookId;
    return inBook && (await isOrphan(current, context)) ? current : undefined;
}

/**
 * Deletes a page or chapter through `perform` and removes it from the
 * inventory.
 * @param {CleanupContext} context
 * @param {string} kind `KIND.page` or `KIND.chapter`.
 * @param {object} entity
 */
async function deleteEntity({ client, inventory, perform }, kind, entity) {
    await perform(
        {
            status: STATUS.deleted,
            kind,
            source: readTracking(entity).source,
            name: entity.name,
            id: entity.id,
        },
        () => client.request("DELETE", `${ENDPOINTS[kind]}/${entity.id}`),
    );
    const entries = kind === KIND.page ? inventory.pages : inventory.chapters;
    entries.splice(entries.indexOf(entity), 1);
}

/**
 * Deletes the orphaned pages of the target, limited to the target chapter
 * for a chapter target.
 * @param {CleanupContext} context
 * @returns {Promise<Set<number>>} IDs of the deleted pages.
 */
async function deleteOrphanPages(context) {
    const { inventory, chapterId } = context;
    const inTarget = (page) =>
        chapterId === undefined || page.chapter_id === chapterId;
    const deleted = new Set();
    for (const page of [...inventory.pages]) {
        if (!inTarget(page) || !(await isOrphan(page, context))) {
            continue;
        }
        const current = await reloadOrphan(context, KIND.page, page);
        if (current && inTarget(current)) {
            await deleteEntity(context, KIND.page, page);
            deleted.add(page.id);
        }
    }
    return deleted;
}

function describePages(pages) {
    return pages.map(({ name, id }) => `"${name}" (${id})`).join(", ");
}

/**
 * Deletes orphaned chapters that are empty once the orphaned pages are gone.
 * A chapter that still contains pages is kept, and the pages are reported.
 * @param {CleanupContext} context
 * @param {Set<number>} deletedPages
 */
async function deleteOrphanChapters(context, deletedPages) {
    for (const chapter of [...context.inventory.chapters]) {
        if (!(await isOrphan(chapter, context))) {
            continue;
        }
        const current = await reloadOrphan(context, KIND.chapter, chapter);
        if (!Array.isArray(current?.pages)) {
            continue;
        }
        const remaining = current.pages.filter(
            ({ id }) => !deletedPages.has(id),
        );
        if (remaining.length > 0) {
            context.warn(
                `Keeping chapter "${chapter.name}" (${chapter.id}) because it still contains ${describePages(remaining)}`,
            );
            continue;
        }
        await deleteEntity(context, KIND.chapter, chapter);
    }
}

function skipReason({ hasFailures, bookHasFailures, repoTag }) {
    if (hasFailures) {
        return "an item in this target failed";
    }
    if (bookHasFailures) {
        return "another target of this book failed";
    }
    if (!repoTag) {
        return "repo-tag is disabled";
    }
    return undefined;
}

/**
 * Deletes tracked pages, and for book targets empty tracked chapters, whose
 * source no longer exists.
 *
 * Nothing happens without `deleteOrphans`. Cleanup is skipped with a warning
 * when an item of the target or of another target in the same book failed,
 * or when repository tracking is disabled.
 * BookStack moves deleted items to its recycle bin.
 * @param {object} options
 * @param {CleanupContext["client"]} options.client
 * @param {CleanupContext["inventory"]} options.inventory
 * @param {string} options.workspace Real path of the workspace.
 * @param {string} options.root Real path of the target.
 * @param {string[]} options.targetPaths Real paths of all targets.
 * @param {number} [options.chapterId] Set for a chapter target.
 * @param {string|false} options.repoTag
 * @param {boolean} options.deleteOrphans
 * @param {boolean} options.hasFailures
 * @param {boolean} [options.bookHasFailures] Whether another target of the
 *   same book failed.
 * @param {Set<string>} [options.activeIds] Stable IDs that files of this run still use.
 * @param {CleanupContext["perform"]} options.perform
 * @param {CleanupContext["warn"]} options.warn
 */
export async function cleanupTarget({
    deleteOrphans,
    hasFailures,
    bookHasFailures = false,
    workspace,
    root,
    targetPaths,
    activeIds = new Set(),
    ...options
}) {
    if (!deleteOrphans) {
        return;
    }
    const reason = skipReason({
        hasFailures,
        bookHasFailures,
        repoTag: options.repoTag,
    });
    if (reason) {
        options.warn(`Skipping orphan cleanup because ${reason}`);
        return;
    }

    const context = {
        ...options,
        activeIds,
        scope: { workspace, root, targetPaths },
    };
    const deletedPages = await deleteOrphanPages(context);
    if (context.chapterId === undefined) {
        await deleteOrphanChapters(context, deletedPages);
    }
}
