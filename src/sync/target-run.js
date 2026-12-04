import { relative, sep } from "node:path";

/**
 * Converts an absolute path to the repository-relative form used in tags
 * and reports.
 * @param {string} workspace Real path of the workspace.
 * @param {string} path
 */
export function repoPath(workspace, path) {
    return relative(workspace, path).split(sep).join("/") || ".";
}

/**
 * @typedef {object} TargetReport
 * @property {string} path Repository-relative target path.
 * @property {number} [bookId]
 * @property {number} [chapterId]
 * @property {object[]} operations Writes, skips and failures in run order.
 * @property {string[]} warnings
 */

/**
 * @typedef {ReturnType<typeof createTargetRun>} TargetRun
 */

/**
 * Creates the state of one target during a sync with its parsed pages, the
 * BookStack content it syncs into and the report of what happened.
 * `layout`, `inventory` and `perform` are set as the sync goes on.
 * @param {object} target A target from selectTargetFiles.
 * @param {string} workspace Real path of the workspace.
 */
export function createTargetRun(target, workspace) {
    /** @type {TargetReport} */
    const report = {
        path: repoPath(workspace, target.path),
        bookId: target.bookId,
        chapterId: target.chapterId,
        operations: [],
        warnings: [],
    };
    /** Parsed pages by absolute file path. */
    const pages = new Map();

    function record(operation) {
        report.operations.push(operation);
    }

    /**
     * Records a failed item. A message that already starts with the source,
     * as parse errors do, loses that prefix, because the report shows the
     * source next to it.
     * @param {"target"|"chapter"|"page"} kind
     * @param {string} source
     * @param {Error} error
     */
    function fail(kind, source, error) {
        const prefix = `${source}: `;
        const reason = error.message.startsWith(prefix)
            ? error.message.slice(prefix.length)
            : error.message;
        record({ status: "failed", kind, source, reason });
    }

    /**
     * Returns the pages of the given files that can be synced, which are the
     * parsed ones without a duplicate stable ID.
     * @param {string[]} files Absolute paths.
     */
    function syncablePages(files) {
        return files
            .map((file) => pages.get(file))
            .filter((page) => page && !page.duplicate);
    }

    const run = {
        target,
        pages,
        report,
        /** @type {{files: string[], chapters: {directory: string, files: string[]}[]}|undefined} */
        layout: undefined,
        /** @type {{bookId: number, pages: object[], chapters: object[]}|undefined} */
        inventory: undefined,
        /** @type {Function|undefined} */
        perform: undefined,
        /**
         * Unused uploads per synced page, deleted during cleanup.
         * @type {{pageId: number, source: string, unusedImages: object[], markdown: string}[]}
         */
        imageCleanup: [],

        /** Whether the files are parsed and the layout is planned. */
        get ready() {
            return run.layout !== undefined;
        },
        /** Whether the book is loaded, so the target can be written. */
        get connected() {
            return run.inventory !== undefined;
        },
        /** Whether anything in the target failed. */
        get failed() {
            return report.operations.some(({ status }) => status === "failed");
        },

        record,
        fail,
        syncablePages,

        /** @param {string} message */
        warn(message) {
            report.warnings.push(message);
        },

        /**
         * Records a page or chapter that was already up to date. Writes are
         * recorded by the write hook instead.
         */
        recordSkip(kind, item, result) {
            if (result.status === "skipped") {
                record({
                    status: "skipped",
                    kind,
                    source: item.source,
                    name: item.name,
                    id: result.id,
                });
            }
        },

        /**
         * Fails every syncable page, or the target itself when it has none,
         * so each affected file appears in the report.
         * @param {Error} error
         */
        failAll(error) {
            const syncable = syncablePages([...pages.keys()]);
            for (const page of syncable) {
                fail("page", page.source, error);
            }
            if (syncable.length === 0) {
                fail("target", report.path, error);
            }
        },
    };
    return run;
}
