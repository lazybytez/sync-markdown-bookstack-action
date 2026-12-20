import { readFile, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { selectTargetFiles } from "../config/target-files.js";
import { planTargetLayout, readChapterMetadata } from "./chapters.js";
import { cleanupTarget } from "./cleanup.js";
import { syncChapter } from "./content-sync.js";
import { deleteUnusedImages } from "./image-cleanup.js";
import { syncPageWithImages } from "./images.js";
import { findTrackedContent, loadBookInventory } from "./inventory.js";
import { ENDPOINTS, KIND } from "./operations.js";
import { parsePage, validatePageIds } from "./page.js";
import { createTargetRun, repoPath } from "./target-run.js";
import { createWriteController } from "./writes.js";

/**
 * @typedef {import("./target-run.js").TargetRun} TargetRun
 */

/**
 * @typedef {object} SyncContext Settings shared by all targets of one sync.
 * @property {{request: Function}} client
 * @property {string|false} repoTag
 * @property {string} workspace Real path of the workspace.
 * @property {boolean} dryRun
 * @property {boolean} deleteOrphans
 * @property {string[]} targetPaths Real paths of all targets, for cleanup.
 */

/**
 * Selects, plans and parses the files of every configured target.
 *
 * Targets and files that cannot be read are marked as failed without
 * stopping the others.
 * @param {SyncContext} context
 * @param {object} configuration
 * @returns {Promise<TargetRun[]>}
 */
async function prepareTargets(context, configuration) {
    const targets = await selectTargetFiles(configuration, {
        continueOnError: true,
    });
    context.targetPaths = targets.map((target) =>
        realTargetPath(context.workspace, configuration.cwd, target),
    );

    return Promise.all(
        targets.map(async (target) => {
            const path = repoPath(configuration.cwd, target.path);
            const run = createTargetRun(target, path);
            await prepareTarget(context, run);
            return run;
        }),
    );
}

/**
 * Returns the real path of a target, or for a target that could not be
 * resolved, its configured path below the real workspace.
 */
function realTargetPath(workspace, cwd, { resolvedPath, path }) {
    return resolvedPath ?? resolve(workspace, relative(cwd, path));
}

/**
 * Plans the layout of one target and parses its pages.
 *
 * A layout error fails the whole target, a parse error only its file.
 * @param {SyncContext} context
 * @param {TargetRun} run
 */
async function prepareTarget(context, run) {
    try {
        if (run.target.error) {
            throw run.target.error;
        }
        run.layout = await planTargetLayout(run.target);
    } catch (error) {
        run.fail(KIND.target, run.report.path, error);
        return;
    }
    for (const file of run.target.files) {
        const source = repoPath(context.workspace, file);
        try {
            const page = parsePage(source, await readFile(file, "utf8"));
            run.pages.set(file, { ...page, file: source, source, path: file });
        } catch (error) {
            run.fail(KIND.page, source, error);
        }
    }
}

/**
 * Fails all files that share a stable ID, since they would write to the
 * same page.
 * @param {TargetRun[]} runs
 */
function rejectDuplicateIds(runs) {
    const runOf = new Map();
    for (const run of runs) {
        for (const page of run.pages.values()) {
            runOf.set(page, run);
        }
    }
    validatePageIds([...runOf.keys()], (error, pages) => {
        for (const page of pages) {
            page.duplicate = true;
            runOf.get(page).fail(KIND.page, page.source, error);
        }
    });
}

/**
 * Returns the ID of the book a target writes into.
 * @param {{request: Function}} client
 * @param {object} target
 * @returns {Promise<number>}
 */
async function bookIdOf(client, target) {
    if (target.chapterId === undefined) {
        return target.bookId;
    }
    const chapter = await client.request(
        "GET",
        `${ENDPOINTS.chapter}/${target.chapterId}`,
    );
    if (!Number.isSafeInteger(chapter?.book_id)) {
        throw new Error(
            `BookStack did not return a book for chapter ${target.chapterId}`,
        );
    }
    return chapter.book_id;
}

/**
 * Loads the book inventory and write hook of each target.
 *
 * Targets in the same book share one inventory, so pages created by one
 * target are known to the next. If the tracking search fails, all targets
 * fail.
 * @param {SyncContext} context
 * @param {TargetRun[]} runs Prepared targets.
 */
async function connectTargets({ client, dryRun }, runs) {
    let tracked;
    try {
        tracked = await findTrackedContent(client);
    } catch (error) {
        for (const run of runs) {
            run.failAll(error);
        }
        return;
    }
    const inventories = new Map();
    for (const run of runs) {
        try {
            const bookId = await bookIdOf(client, run.target);
            if (!inventories.has(bookId)) {
                inventories.set(
                    bookId,
                    await loadBookInventory(client, bookId, tracked),
                );
            }
            run.inventory = inventories.get(bookId);
            run.perform = createWriteController({
                dryRun,
                onOperation: ({ unrecorded, ...operation }) => {
                    if (!unrecorded) {
                        run.record(operation);
                    }
                },
            });
        } catch (error) {
            run.failAll(error);
        }
    }
}

/**
 * Returns the options shared by all sync and cleanup calls of a target.
 * @param {SyncContext} context
 * @param {TargetRun} run
 */
function syncOptions(context, run) {
    return {
        client: context.client,
        repoTag: context.repoTag,
        inventory: run.inventory,
        perform: run.perform,
        warn: run.warn,
    };
}

/**
 * Wraps a write hook so that page writes are not recorded.
 *
 * A page with images can be written several times, so syncPages records only
 * its final result.
 * @param {import("./content-sync.js").Perform} perform
 */
function withoutPageRecords(perform) {
    return (operation, write) =>
        perform(
            { ...operation, unrecorded: operation.kind === KIND.page },
            write,
        );
}

/**
 * Syncs files as pages at the book level, or inside `chapterId` when given,
 * together with the local images they link to.
 *
 * Uploads that a page no longer uses are kept for cleanup.
 * @param {SyncContext} context
 * @param {TargetRun} run
 * @param {string[]} files Absolute paths.
 * @param {number|string} [chapterId]
 */
async function syncPages(context, run, files, chapterId) {
    const options = syncOptions(context, run);
    for (const page of run.syncablePages(files)) {
        try {
            const result = await syncPageWithImages({
                ...options,
                perform: withoutPageRecords(options.perform),
                page,
                file: page.path,
                workspace: context.workspace,
                dryRun: context.dryRun,
                chapterId,
            });
            run.record({
                status: result.status,
                kind: KIND.page,
                source: page.source,
                name: page.name,
                id: result.id,
            });
            if (result.unusedImages?.length) {
                run.unusedUploads.push({
                    pageId: result.id,
                    source: page.source,
                    unusedImages: result.unusedImages,
                    markdown: result.markdown,
                });
            }
        } catch (error) {
            run.fail(KIND.page, page.source, error);
        }
    }
}

/**
 * Syncs the chapter of a first-level directory, then its pages.
 *
 * If the chapter fails, its pages are skipped and fail with the same reason.
 * @param {SyncContext} context
 * @param {TargetRun} run
 * @param {{directory: string, files: string[]}} planned
 */
async function syncChapterDirectory(context, run, { directory, files }) {
    const source = repoPath(context.workspace, directory);
    let chapterId;
    try {
        const chapter = { ...(await readChapterMetadata(directory)), source };
        const result = await syncChapter({
            ...syncOptions(context, run),
            chapter,
        });
        run.recordSkip(KIND.chapter, chapter, result);
        chapterId = result.id;
    } catch (error) {
        run.fail(KIND.chapter, source, error);
        const reason = new Error(
            `Chapter "${source}" failed: ${error.message}`,
        );
        for (const page of run.syncablePages(files)) {
            run.fail(KIND.page, page.source, reason);
        }
        return;
    }
    await syncPages(context, run, files, chapterId);
}

/**
 * Syncs the pages of one target, then its chapters.
 * @param {SyncContext} context
 * @param {TargetRun} run
 */
async function syncTarget(context, run) {
    await syncPages(context, run, run.layout.files, run.target.chapterId);
    for (const chapter of run.layout.chapters) {
        await syncChapterDirectory(context, run, chapter);
    }
}

/**
 * Returns the stable IDs still in use per book, so cleanup keeps pages whose
 * files moved to another target.
 * @param {TargetRun[]} runs
 * @returns {Map<number, Set<string>>}
 */
function activeIdsByBook(runs) {
    const ids = new Map();
    for (const { inventory, pages } of runs) {
        const bookIds = ids.get(inventory.bookId) ?? new Set();
        for (const { id } of pages.values()) {
            if (id !== undefined) {
                bookIds.add(id);
            }
        }
        ids.set(inventory.bookId, bookIds);
    }
    return ids;
}

/**
 * Deletes the uploads that the pages of a target no longer use.
 *
 * Like orphan cleanup, this needs `delete-orphans` and a target without
 * failures.
 * @param {SyncContext} context
 * @param {TargetRun} run
 */
async function deleteUnusedUploads(context, run) {
    if (!context.deleteOrphans || run.failed) {
        return;
    }
    for (const unused of run.unusedUploads) {
        await deleteUnusedImages({
            ...unused,
            client: context.client,
            repoTag: context.repoTag,
            perform: run.perform,
            dryRun: context.dryRun,
        });
    }
}

/**
 * Deletes the unused uploads and the orphans of every synced target.
 * @param {SyncContext} context
 * @param {TargetRun[]} runs
 */
async function cleanupTargets(context, runs) {
    const activeIds = activeIdsByBook(runs);
    for (const run of runs) {
        try {
            await deleteUnusedUploads(context, run);
            await cleanupTarget({
                ...syncOptions(context, run),
                workspace: context.workspace,
                root: run.target.resolvedPath,
                targetPaths: context.targetPaths,
                chapterId: run.target.chapterId,
                deleteOrphans: context.deleteOrphans,
                hasFailures: run.failed,
                activeIds: activeIds.get(run.inventory.bookId),
            });
        } catch (error) {
            run.fail(KIND.target, run.report.path, error);
        }
    }
}

/**
 * Syncs all configured targets to BookStack.
 *
 * Prepares the files, loads the BookStack content, syncs each target and
 * deletes orphans. Failures are recorded per page, chapter or target without
 * stopping the sync.
 * @param {object} options
 * @param {{request: Function}} options.client
 * @param {Awaited<ReturnType<import("../config/targets.js").loadTargets>>} options.configuration
 * @param {string|false} options.repoTag
 * @param {boolean} options.deleteOrphans
 * @param {boolean} options.dryRun
 * @returns {Promise<import("./target-run.js").TargetReport[]>} One report per
 *   target, in configuration order.
 */
export async function syncRepository({ configuration, ...settings }) {
    const context = {
        ...settings,
        workspace: await realpath(configuration.cwd),
    };
    const runs = await prepareTargets(context, configuration);
    rejectDuplicateIds(runs);

    const ready = runs.filter((run) => run.ready);
    if (ready.length > 0) {
        await connectTargets(context, ready);
        const connected = ready.filter((run) => run.connected);
        for (const run of connected) {
            await syncTarget(context, run);
        }
        await cleanupTargets(context, connected);
    }
    return runs.map((run) => run.report);
}
