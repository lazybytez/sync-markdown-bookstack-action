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
 * API paths of the BookStack entities a sync writes.
 */
export const ENDPOINTS = Object.freeze({
    [KIND.chapter]: "/chapters",
    [KIND.page]: "/pages",
    [KIND.image]: "/image-gallery",
    [KIND.attachment]: "/attachments",
});
