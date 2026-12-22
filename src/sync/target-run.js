import { relative, sep } from "node:path";
import { KIND, STATUS } from "./operations.js";

/**
 * Converts an absolute path to the repository-relative form used in tags
 * and reports.
 * @param {string} base Directory the path is relative to, usually the
 *   workspace.
 * @param {string} path
 */
export function repoPath(base, path) {
    return relative(base, path).split(sep).join("/") || ".";
}

/**
 * Returns the message of an error without a leading source, as parse errors
 * have it, because the report shows the source next to it.
 */
function reasonFor(source, error) {
    const prefix = `${source}: `;
    return error.message.startsWith(prefix)
        ? error.message.slice(prefix.length)
        : error.message;
}

/**
 * @typedef {object} TargetReport
 * @property {string} path Repository-relative target path.
 * @property {number} [bookId]
 * @property {string} [bookSlug]
 * @property {number} [chapterId]
 * @property {string} [chapterSlug]
 * @property {object[]} operations Writes, skips and failures in run order.
 * @property {string[]} warnings
 */

/**
 * @typedef {ReturnType<typeof createTargetRun>} TargetRun
 */

/**
 * Creates the state of one target during a sync.
 *
 * It holds the parsed pages, the BookStack content the target syncs into and
 * the report of what happened. `layout`, `inventory` and `perform` are set as
 * the sync goes on.
 * @param {object} target A target from selectTargetFiles.
 * @param {string} path Repository-relative path of the target for the report.
 */
export function createTargetRun(target, path) {
    /** @type {TargetReport} */
    const report = {
        path,
        bookId: target.bookId,
        bookSlug: target.bookSlug,
        chapterId: target.chapterId,
        chapterSlug: target.chapterSlug,
        operations: [],
        warnings: [],
    };
    /** Parsed pages by absolute file path. */
    const pages = new Map();

    function record(operation) {
        report.operations.push(operation);
    }

    /**
     * Records a failed item.
     * @param {string} kind A `KIND`.
     * @param {string} source
     * @param {Error} error
     */
    function fail(kind, source, error) {
        const reason = reasonFor(source, error);
        record({ status: STATUS.failed, kind, source, reason });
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
        /** @type {{bookId: number, slug: string, pages: object[], chapters: object[]}|undefined} */
        inventory: undefined,
        /** @type {Function|undefined} */
        perform: undefined,
        /**
         * The synced pages with the Markdown and result of their last sync.
         * @type {{page: object, chapterId?: number|string, markdown: string, operation: object, result: object}[]}
         */
        syncedPages: [],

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
            return report.operations.some(
                ({ status }) => status === STATUS.failed,
            );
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
            if (result.status !== STATUS.skipped) {
                return;
            }
            record({
                status: STATUS.skipped,
                kind,
                source: item.source,
                name: item.name,
                id: result.id,
            });
        },

        /**
         * Sets the IDs of the book and chapter once a destination given by
         * slug is resolved.
         * @param {{bookId: number, chapterId?: number}} destination
         */
        setDestination({ bookId, chapterId }) {
            Object.assign(run.target, { bookId, chapterId });
            Object.assign(report, { bookId, chapterId });
        },

        /**
         * Fails every syncable page, or the target itself when it has none,
         * so each affected file appears in the report.
         * @param {Error} error
         */
        failAll(error) {
            const syncable = syncablePages([...pages.keys()]);
            for (const page of syncable) {
                fail(KIND.page, page.source, error);
            }
            if (syncable.length === 0) {
                fail(KIND.target, report.path, error);
            }
        },
    };
    return run;
}
