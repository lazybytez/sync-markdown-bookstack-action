/**
 * Kinds of item an operation applies to. Pages and chapters use the type
 * names of the BookStack API.
 */
export const KIND = Object.freeze({
    target: "target",
    chapter: "chapter",
    page: "page",
});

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
});
