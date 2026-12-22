import { deleteUnusedAssets } from "./asset-cleanup.js";
import { syncPageWithAssets } from "./assets.js";
import { KIND, STATUS, unreported } from "./operations.js";

/**
 * @typedef {import("./repository.js").SyncContext} SyncContext
 * @typedef {import("./target-run.js").TargetRun} TargetRun
 */

/**
 * Returns the options shared by all sync and cleanup calls of a target.
 * @param {SyncContext} context
 * @param {TargetRun} run
 */
export function syncOptions(context, run) {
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
 * Wraps a write hook so that no write is recorded.
 * @param {import("./content-sync.js").Perform} perform
 */
function withoutRecords(perform) {
    return (operation, write) => perform(unreported(operation), write);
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
export async function syncPages(context, run, files, chapterId) {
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
 * @param {import("./content-sync.js").Perform} [perform]
 */
async function syncPageContent(
    context,
    run,
    { page, chapterId, markdown },
    perform = withoutPageRecords(run.perform),
) {
    const result = await syncPageWithAssets({
        ...syncOptions(context, run),
        perform,
        page: { ...page, markdown },
        file: page.path,
        workspace: context.workspace,
        baseUrl: context.baseUrl,
        attachments: context.attachments,
        diagrams: context.diagrams,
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
 * report keeps one entry per page. A dry run plans the same uploads again, so
 * it does not report them here.
 * @param {SyncContext} context
 * @param {TargetRun[]} runs
 */
export async function relinkPages(context, runs) {
    for (const run of runs) {
        for (const entry of run.syncedPages) {
            try {
                const markdown = await context.links.rewrite(entry.page, run, {
                    report: true,
                });
                if (markdown === entry.markdown) {
                    continue;
                }

                const result = await syncPageContent(
                    context,
                    run,
                    { ...entry, markdown },
                    context.dryRun ? withoutRecords(run.perform) : undefined,
                );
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
 * Deletes the uploads that the pages of a target no longer use.
 *
 * Like orphan cleanup, this needs `delete-orphans` and a target without
 * failures. A failed deletion fails only its page.
 * @param {SyncContext} context
 * @param {TargetRun} run
 */
export async function deleteUnusedUploads(context, run) {
    if (!context.deleteOrphans || run.failed) {
        return;
    }
    for (const { page, result } of run.syncedPages) {
        try {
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
        } catch (error) {
            run.fail(KIND.page, page.source, error);
        }
    }
}
