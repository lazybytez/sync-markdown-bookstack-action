/**
 * Kinds of item an operation applies to. Pages and chapters use the type
 * names of the BookStack API.
 */
export const KIND = Object.freeze({
    target: "target",
    chapter: "chapter",
    page: "page",
    image: "image",
    attachment: "attachment",
});

/**
 * Kinds that the outputs and the summary table count. Uploads are logged but
 * not counted, because they belong to their page.
 */
export const COUNTED_KINDS = Object.freeze([
    KIND.target,
    KIND.chapter,
    KIND.page,
]);

/**
 * Outcomes of an operation, in the order the report lists them.
 */
export const STATUS = Object.freeze({
    created: "created",
    updated: "updated",
    adopted: "adopted",
    deleted: "deleted",
    skipped: "skipped",
    failed: "failed",
});

/**
 * API paths of the BookStack entities a sync reads and writes.
 */
export const ENDPOINTS = Object.freeze({
    book: "/books",
    [KIND.chapter]: "/chapters",
    [KIND.page]: "/pages",
    [KIND.image]: "/image-gallery",
    [KIND.attachment]: "/attachments",
});

const UNREPORTED = Symbol("unreported");

/**
 * Marks an operation that is not reported on its own, because it only
 * prepares or follows up another write, such as the tag updates around an
 * upload.
 * @param {object} operation
 */
export function unreported(operation) {
    return { ...operation, [UNREPORTED]: true };
}

/**
 * Checks whether an operation appears in the log, the job summary and the
 * outputs.
 * @param {object} operation
 */
export function isReported(operation) {
    return operation[UNREPORTED] !== true;
}
