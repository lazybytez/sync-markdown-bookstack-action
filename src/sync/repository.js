import { readFile, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { selectTargetFiles } from "../config/target-files.js";
import { deleteUnusedAssets } from "./asset-cleanup.js";
import { syncPageWithAssets } from "./assets.js";
import { planTargetLayout, readChapterMetadata } from "./chapters.js";
import { cleanupTarget } from "./cleanup.js";
import { syncChapter } from "./content-sync.js";
import { resolveDestination } from "./destinations.js";
import { findTrackedContent, loadBookInventory } from "./inventory.js";
import { createLinkIndex } from "./links.js";
import { isReported, KIND, STATUS, unreported } from "./operations.js";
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
 * @property {string} baseUrl Base URL of the BookStack installation, without
 *   a trailing slash.
 * @property {import("./links.js").RepositoryLocation} [location]
 * @property {string[]} attachments Globs of the files uploaded as attachments.
 * @property {{render: Function}} [kroki] Renders Mermaid diagrams.
 * @property {ReturnType<typeof createLinkIndex>} links Set once the targets
 *   are connected.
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
 * Resolves the destination of each target and loads its book inventory and
 * write hook.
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
            const destination = await resolveDestination(client, run.target);
            run.setDestination(destination);
            const { bookId } = destination;
            if (!inventories.has(bookId)) {
                inventories.set(
                    bookId,
                    await loadBookInventory(client, bookId, tracked),
                );
            }
            run.inventory = inventories.get(bookId);
            run.perform = createWriteController({
                dryRun,
                onOperation: (operation) => {
                    if (isReported(operation)) {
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
            operation.kind === KIND.page ? unreported(operation) : operation,
            write,
        );
}

/**
 * Syncs files as pages at the book level, or inside `chapterId` when given,
 * together with the local images and attachments they link to.
 *
 * Uploads that a page no longer uses are kept for cleanup.
 * @param {SyncContext} context
 * @param {TargetRun} run
 * @param {string[]} files Absolute paths.
 * @param {number|string} [chapterId]
 */
async function syncPages(context, run, files, chapterId) {
    for (const page of run.syncablePages(files)) {
        try {
            const markdown = await context.links.rewrite(page, run);
            const result = await syncPageContent(context, run, {
                page,
                chapterId,
                markdown,
            });
            const operation = {
                status: result.status,
                kind: KIND.page,
                source: page.source,
                name: page.name,
                id: result.id,
            };
            run.record(operation);
            run.syncedPages.push({
                page,
                chapterId,
                markdown,
                operation,
                result,
            });
        } catch (error) {
            run.fail(KIND.page, page.source, error);
        }
    }
}

/**
 * Syncs a page with the given Markdown and its uploads, and notes its ID
 * for links from other pages.
 * @param {SyncContext} context
 * @param {TargetRun} run
 * @param {{page: object, chapterId?: number|string, markdown: string}} entry
 */
async function syncPageContent(context, run, { page, chapterId, markdown }) {
    const options = syncOptions(context, run);
    const result = await syncPageWithAssets({
        ...options,
        perform: withoutPageRecords(options.perform),
        page: { ...page, markdown },
        file: page.path,
        workspace: context.workspace,
        baseUrl: context.baseUrl,
        attachments: context.attachments,
        kroki: context.kroki,
        dryRun: context.dryRun,
        chapterId,
        adoptWithin: run.target.chapterId,
    });
    context.links.notePage(page.path, result, result.status !== STATUS.skipped);
    return result;
}

/**
 * Returns the status of a page that was synced twice in one run.
 */
function combinedStatus(first, second) {
    if (first !== STATUS.skipped || second === STATUS.skipped) {
        return first;
    }
    return STATUS.updated;
}

/**
 * Syncs the pages again whose links changed after they were written.
 *
 * A link to a page that the run creates later, or to a heading of a page that
 * the run changes later, is only known once all targets are synced. The
 * report keeps one entry per page.
 * @param {SyncContext} context
 * @param {TargetRun[]} runs
 */
async function relinkPages(context, runs) {
    for (const run of runs) {
        for (const entry of run.syncedPages) {
            try {
                const markdown = await context.links.rewrite(entry.page, run, {
                    report: true,
                });
                if (markdown === entry.markdown) {
                    continue;
                }

                const result = await syncPageContent(context, run, {
                    ...entry,
                    markdown,
                });
                entry.markdown = markdown;
                entry.result = result;
                entry.operation.status = combinedStatus(
                    entry.operation.status,
                    result.status,
                );
            } catch (error) {
                run.fail(KIND.page, entry.page.source, error);
            }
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
        context.links.noteChapter(
            directory,
            result,
            result.status !== STATUS.skipped,
        );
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
 * Returns a check whether any target of a book failed.
 *
 * A file of a failed target may still use the stable ID of a page that
 * another target would delete. A failed chapter target whose book is not
 * known counts for every book.
 * @param {TargetRun[]} runs All targets, including the ones that failed early.
 * @returns {(bookId: number) => boolean}
 */
function bookFailures(runs) {
    const failed = runs.filter((run) => run.failed);
    const bookIds = new Set(
        failed.map((run) => run.inventory?.bookId ?? run.target.bookId),
    );
    return (bookId) => bookIds.has(undefined) || bookIds.has(bookId);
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
    for (const { page, result } of run.syncedPages) {
        await deleteUnusedAssets({
            pageId: result.id,
            source: page.source,
            unusedAssets: result.unusedAssets ?? [],
            markdown: result.markdown,
            baseUrl: context.baseUrl,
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
 * @param {TargetRun[]} connected The targets that were synced.
 * @param {TargetRun[]} runs All targets.
 */
async function cleanupTargets(context, connected, runs) {
    const activeIds = activeIdsByBook(connected);
    const bookHasFailures = bookFailures(runs);
    for (const run of connected) {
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
                bookHasFailures: bookHasFailures(run.inventory.bookId),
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
 * Prepares the files, loads the BookStack content, syncs each target, updates
 * links that are only known at the end and deletes orphans. Failures are
 * recorded per page, chapter or target without stopping the sync.
 * @param {object} options
 * @param {{request: Function}} options.client
 * @param {Awaited<ReturnType<import("../config/targets.js").loadTargets>>} options.configuration
 * @param {string} options.baseUrl Base URL of the BookStack installation,
 *   for links between pages.
 * @param {{render: Function}} [options.kroki] Renders Mermaid diagrams.
 * @param {import("./links.js").RepositoryLocation} [options.location] Where
 *   GitHub shows the repository, for links to files that are not synced.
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
        baseUrl: settings.baseUrl?.replace(/\/+$/, ""),
        attachments: configuration.attachments ?? [],
    };
    const runs = await prepareTargets(context, configuration);
    rejectDuplicateIds(runs);

    const ready = runs.filter((run) => run.ready);
    if (ready.length > 0) {
        await connectTargets(context, ready);
        const connected = ready.filter((run) => run.connected);
        context.links = createLinkIndex({ ...context, runs: ready });
        for (const run of connected) {
            await syncTarget(context, run);
        }
        await relinkPages(context, connected);
        await cleanupTargets(context, connected, runs);
    }
    return runs.map((run) => run.report);
}
