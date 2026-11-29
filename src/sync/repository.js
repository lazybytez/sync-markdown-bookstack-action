import { readFile, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { selectTargetFiles } from "../config/target-files.js";
import {
    planTargetLayout,
    readChapterMetadata,
    syncChapterPages,
} from "./chapters.js";
import { cleanupTarget } from "./cleanup.js";
import { syncChapter, syncPage } from "./content-sync.js";
import { findTrackedContent, loadBookInventory } from "./inventory.js";
import { parsePage, validatePageIds } from "./page.js";
import { createWriteController } from "./writes.js";

function repoPath(workspace, path) {
    return relative(workspace, path).split(sep).join("/") || ".";
}

function fail(report, kind, source, error) {
    report.operations.push({
        status: "failed",
        kind,
        source,
        reason: error.message,
    });
}

async function prepareTarget(target, targets, workspace) {
    const report = {
        path: repoPath(workspace, target.path),
        bookId: target.bookId,
        chapterId: target.chapterId,
        operations: [],
        warnings: [],
    };
    const pages = new Map();
    const state = { target, report, pages };
    try {
        if (target.error) {
            throw target.error;
        }
        state.layout = await planTargetLayout(target, targets);
    } catch (error) {
        fail(report, "target", report.path, error);
        return state;
    }

    for (const file of target.files) {
        const source = repoPath(workspace, file);
        try {
            const page = parsePage(source, await readFile(file, "utf8"));
            pages.set(file, { ...page, file: source, source });
        } catch (error) {
            fail(report, "page", source, error);
        }
    }
    return state;
}

function protectDuplicateIds(states) {
    const byPage = new Map();
    for (const state of states) {
        for (const [file, page] of state.pages) {
            byPage.set(page, { state, file });
        }
    }
    validatePageIds([...byPage.keys()], (error, pages) => {
        for (const page of pages) {
            const { state, file } = byPage.get(page);
            page.duplicate = true;
            fail(state.report, "page", state.pages.get(file).source, error);
        }
    });
}

function failTarget(state, error) {
    const { report, pages } = state;
    let count = 0;
    for (const page of pages.values()) {
        if (!page.duplicate) {
            fail(report, "page", page.source, error);
            count++;
        }
    }
    if (!count) {
        fail(report, "target", report.path, error);
    }
}

async function inventoryFor(client, target, tracked, inventories) {
    let bookId = target.bookId;
    if (target.chapterId !== undefined) {
        const chapter = await client.request(
            "GET",
            `/chapters/${target.chapterId}`,
        );
        bookId = chapter?.book_id;
        if (!Number.isSafeInteger(bookId)) {
            throw new Error(
                `BookStack did not return a book for chapter ${target.chapterId}`,
            );
        }
    }
    if (!inventories.has(bookId)) {
        inventories.set(
            bookId,
            await loadBookInventory(client, bookId, tracked),
        );
    }
    return inventories.get(bookId);
}

function recordSkip(report, kind, item, result) {
    if (result.status === "skipped") {
        report.operations.push({
            status: "skipped",
            kind,
            source: item.source,
            name: item.name,
            id: result.id,
        });
    }
}

async function applyTarget(state, client, repoTag, workspace) {
    const { report, pages, target, layout, inventory, perform } = state;
    const warn = (warning) => report.warnings.push(warning);
    async function visit(file, chapterId) {
        const page = pages.get(file);
        if (!page || page.duplicate) {
            return;
        }
        try {
            const result = await syncPage({
                client,
                inventory,
                page,
                chapterId,
                repoTag,
                perform,
                warn,
            });
            recordSkip(report, "page", page, result);
        } catch (error) {
            fail(report, "page", page.source, error);
        }
    }

    for (const file of layout.files) {
        await visit(file, target.chapterId);
    }
    for (const { directory, files } of layout.chapters) {
        const source = repoPath(workspace, directory);
        try {
            await syncChapterPages(
                files,
                async () => {
                    const chapter = {
                        ...(await readChapterMetadata(directory)),
                        source,
                    };
                    const result = await syncChapter({
                        client,
                        inventory,
                        chapter,
                        repoTag,
                        perform,
                        warn,
                    });
                    recordSkip(report, "chapter", chapter, result);
                    return result.id;
                },
                visit,
            );
        } catch (error) {
            fail(report, "chapter", source, error);
            for (const file of files) {
                const page = pages.get(file);
                if (page && !page.duplicate) {
                    fail(
                        report,
                        "page",
                        page.source,
                        new Error(
                            `Chapter "${source}" failed: ${error.message}`,
                        ),
                    );
                }
            }
        }
    }
}

/**
 * Syncs repository targets and returns individual operations and warnings.
 * @param {object} options
 */
export async function syncRepository({
    client,
    configuration,
    repoTag,
    deleteOrphans,
    dryRun,
}) {
    const workspace = await realpath(configuration.cwd);
    const targets = await selectTargetFiles(configuration, {
        continueOnError: true,
    });
    const resolvedTargets = targets.filter(({ resolvedPath }) => resolvedPath);
    const targetPaths = targets.map(
        ({ resolvedPath, path }) =>
            resolvedPath ??
            resolve(workspace, relative(configuration.cwd, path)),
    );
    const states = await Promise.all(
        targets.map((target) =>
            prepareTarget(target, resolvedTargets, workspace),
        ),
    );
    protectDuplicateIds(states);
    const ready = states.filter(({ layout }) => layout);
    let tracked = [];
    if (ready.length) {
        try {
            tracked = await findTrackedContent(client);
        } catch (error) {
            for (const state of ready) {
                failTarget(state, error);
            }
            return states.map(({ report }) => report);
        }
    }

    const inventories = new Map();
    const activeIds = new Map();
    for (const state of ready) {
        try {
            state.inventory = await inventoryFor(
                client,
                state.target,
                tracked,
                inventories,
            );
            const { bookId } = state.inventory;
            const ids = activeIds.get(bookId) ?? new Set();
            for (const page of state.pages.values()) {
                if (page.id !== undefined) {
                    ids.add(page.id);
                }
            }
            activeIds.set(bookId, ids);
            state.perform = createWriteController({
                dryRun,
                onOperation: (operation) =>
                    state.report.operations.push(operation),
            });
        } catch (error) {
            failTarget(state, error);
        }
    }

    const writable = ready.filter(({ inventory }) => inventory);
    for (const state of writable) {
        await applyTarget(state, client, repoTag, workspace);
    }
    for (const { target, report, inventory, perform } of writable) {
        try {
            await cleanupTarget({
                client,
                inventory,
                workspace,
                repoTag,
                deleteOrphans,
                perform,
                activeIds: activeIds.get(inventory.bookId),
                root: target.resolvedPath,
                targetPaths,
                chapterId: target.chapterId,
                hasFailures: report.operations.some(
                    ({ status }) => status === "failed",
                ),
                warn: (warning) => report.warnings.push(warning),
            });
        } catch (error) {
            fail(report, "target", report.path, error);
        }
    }

    return states.map(({ report }) => report);
}
