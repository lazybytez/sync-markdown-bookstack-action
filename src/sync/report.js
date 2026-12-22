import { COUNTED_KINDS, STATUS } from "./operations.js";

const SUMMARY_TITLE = "BookStack Sync";
const COLUMNS = Object.freeze([...Object.values(STATUS), "total"]);
const ICONS = Object.freeze({
    [STATUS.created]: "🆕",
    [STATUS.updated]: "🔄",
    [STATUS.adopted]: "🤝",
    [STATUS.deleted]: "🗑️",
    [STATUS.skipped]: "⏭️",
    [STATUS.failed]: "❌",
});
const HTML_ESCAPES = Object.freeze({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
});

/**
 * Escapes text for the job summary, a Markdown file of HTML blocks. Line
 * breaks become `<br>`, because a blank line would end the HTML block and
 * let the rest of the text render as Markdown.
 * @param {unknown} value
 */
function escapeHtml(value) {
    return String(value)
        .replace(/[&<>"']/g, (match) => HTML_ESCAPES[match])
        .replace(/\r\n|\r|\n/g, "<br>");
}

function capitalize(text) {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Names a target with its destination, such as `docs (book 12)`.
 *
 * A destination given by slug that was not resolved is named by its slugs,
 * such as `docs (chapter handbook/operations)`.
 */
function targetLabel({ path, bookId, bookSlug, chapterId, chapterSlug }) {
    const book = bookId ?? bookSlug;
    if (chapterId !== undefined) {
        return `${path} (chapter ${chapterId})`;
    }
    if (chapterSlug !== undefined) {
        return `${path} (chapter ${book}/${chapterSlug})`;
    }
    return `${path} (book ${book})`;
}

/**
 * Describes an operation in one line, such as `🆕 created page docs/guide.md`.
 */
function describe({ status, kind, source, upload }) {
    const item = upload ? `${upload} of ${source}` : source;
    return `${ICONS[status]} ${status} ${kind} ${item}`;
}

/**
 * Keeps a log message from issuing workflow commands, which `core.info` does
 * not. The runner reads `::` at the start of a line and `##[` anywhere in it
 * as a command, and a file name can hold both.
 * @param {string} text
 */
function plainLine(text) {
    return text
        .replaceAll("\r", "\\r")
        .replaceAll("\n", "\\n")
        .replaceAll("##[", "## [");
}

function allOperations(targets) {
    return targets.flatMap(({ operations }) => operations);
}

/**
 * Describes every failed item as `source: reason`, for the log, the job
 * summary and the message that fails the run.
 * @param {{operations: object[]}[]} targets
 * @returns {string[]}
 */
export function describeFailures(targets) {
    return allOperations(targets)
        .filter(({ status }) => status === STATUS.failed)
        .map(({ source, reason }) => `${source}: ${reason}`);
}

/**
 * Counts operations per status plus their total, for the outputs and the
 * summary table. Only the `COUNTED_KINDS` count.
 * @param {{status: string, kind: string}[]} operations
 * @returns {Record<string, number>}
 */
function countOperations(operations) {
    const counts = Object.fromEntries(COLUMNS.map((column) => [column, 0]));
    for (const { status, kind } of operations) {
        if (!COUNTED_KINDS.includes(kind)) {
            continue;
        }
        counts[status]++;
        counts.total++;
    }
    return counts;
}

/**
 * Logs the warnings and operations of one target in a collapsible group.
 * Every operation is one line. A failure is followed by its reason as an error
 * annotated with the source file.
 */
async function logTarget(actions, target, dryRun) {
    const prefix = dryRun ? "Dry run: " : "";

    await actions.group(targetLabel(target), async () => {
        for (const warning of target.warnings) {
            actions.warning(warning, { file: target.path });
        }

        for (const operation of target.operations) {
            actions.info(plainLine(`${prefix}${describe(operation)}`));
            if (operation.status === STATUS.failed) {
                actions.error(operation.reason, { file: operation.source });
            }
        }
    });
}

/**
 * Logs the counts of all targets in one line below the groups, without the
 * ones that are zero. A run without any item logs nothing.
 */
function logTotals(actions, totals, dryRun) {
    const counts = Object.values(STATUS)
        .filter((status) => totals[status] > 0)
        .map((status) => `${ICONS[status]} ${totals[status]} ${status}`);
    if (counts.length > 0) {
        const prefix = dryRun ? "Dry run" : "Total";
        actions.info(`${prefix}: ${counts.join(", ")}`);
    }
}

/**
 * Builds one table row with the escaped label and one count per column.
 */
function tableRow(label, counts) {
    return [
        escapeHtml(label),
        ...COLUMNS.map((column) => String(counts[column])),
    ];
}

function columnLabel(column) {
    const label = capitalize(column);
    return ICONS[column] ? `${ICONS[column]} ${label}` : label;
}

/**
 * Builds the count table with a header, one row per target and a totals row.
 */
function countsTable(targets, totals) {
    const header = ["Target", ...COLUMNS].map((column) => ({
        header: true,
        data: columnLabel(column),
    }));
    const rows = targets.map((target) =>
        tableRow(targetLabel(target), countOperations(target.operations)),
    );

    return [header, ...rows, tableRow("Totals", totals)];
}

/**
 * Lists every failure as escaped text, starting with an error that stopped
 * the whole sync.
 */
function failureItems({ targets, error }) {
    const failures = describeFailures(targets);
    const items = error ? [error.message, ...failures] : failures;

    return items.map(escapeHtml);
}

/**
 * Builds the HTML list of changes a dry run would make.
 */
function plannedChanges(targets) {
    const items = allOperations(targets)
        .filter(
            ({ status }) =>
                status !== STATUS.failed && status !== STATUS.skipped,
        )
        .map((operation) => `<li>${escapeHtml(describe(operation))}</li>`);

    return items.length
        ? `<ul>${items.join("")}</ul>`
        : "<p>No changes planned.</p>";
}

/**
 * Writes the job summary with a count table per target, the failures and,
 * for a dry run, the planned changes.
 */
async function writeSummary(summary, result, totals) {
    summary.addHeading(SUMMARY_TITLE, 2);
    if (result.dryRun) {
        summary.addRaw(
            "<p><strong>Dry run:</strong> no changes were written to BookStack.</p>",
            true,
        );
    }

    summary.addTable(countsTable(result.targets, totals));

    const failures = failureItems(result);
    if (failures.length) {
        summary.addHeading("Failures", 3).addList(failures);
    }

    if (result.dryRun) {
        summary.addDetails("Planned changes", plannedChanges(result.targets));
    }

    await summary.write();
}

/**
 * Reports a sync run. It logs every target, sets one output per status and
 * the total, and writes the job summary when one is given. A summary that
 * cannot be written only causes a warning, because the sync itself is done.
 * @param {typeof import("@actions/core")} actions
 * @param {{targets: object[], dryRun?: boolean, error?: Error}} result
 * @param {typeof import("@actions/core").summary} [summary]
 */
export async function reportRun(actions, result, summary) {
    for (const target of result.targets) {
        await logTarget(actions, target, result.dryRun);
    }

    const totals = countOperations(allOperations(result.targets));
    logTotals(actions, totals, result.dryRun);
    for (const [status, count] of Object.entries(totals)) {
        actions.setOutput(status, count);
    }

    if (!summary) {
        return;
    }
    try {
        await writeSummary(summary, result, totals);
    } catch (error) {
        actions.warning(
            `Could not write the BookStack job summary: ${error.message}`,
        );
    }
}
