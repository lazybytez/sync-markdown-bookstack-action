import { createHash } from "node:crypto";
import { exceedsTagLength, MAX_TAG_LENGTH } from "../bookstack/limits.js";

/**
 * BookStack tag names that link a page or chapter to its repository source.
 */
export const TRACKING_TAGS = Object.freeze({
    source: "sync-source",
    hash: "sync-hash",
    repo: "sync-repo",
    id: "sync-id",
});

/**
 * BookStack tag names that record the uploads of a page. Images cannot carry
 * tags, so their page does.
 */
export const ASSET_TAGS = Object.freeze({
    record: "sync-asset",
    pending: "sync-asset-pending",
});

const RESERVED_TAGS = [
    ...Object.values(TRACKING_TAGS),
    ...Object.values(ASSET_TAGS),
];

const trackingFields = new Map(
    Object.entries(TRACKING_TAGS).map(([field, name]) => [name, field]),
);
const tagList = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * Reads the tracking tags of a page or chapter into `source`, `hash`, `repo`
 * and `id`.
 *
 * Tag names are compared case-insensitively, as BookStack does. A field that
 * appears twice sets `ambiguous`, because its owner is unclear.
 * @param {{tags?: {name: string, value: string}[]}} entity
 * @returns {{source?: string, hash?: string, repo?: string, id?: string, ambiguous?: true}}
 */
export function readTracking(entity) {
    const tracking = {};
    for (const tag of entity.tags ?? []) {
        const field = trackingFields.get(tag.name.toLowerCase());
        if (!field) {
            continue;
        }
        if (Object.hasOwn(tracking, field)) {
            tracking.ambiguous = true;
        }
        tracking[field] = tag.value;
    }
    return tracking;
}

/**
 * Checks whether tracking names this repository. With repo tags disabled
 * (`false`), only tracking without a repository matches. Ambiguous tracking
 * never matches.
 * @param {ReturnType<typeof readTracking>} tracking
 * @param {string|false} repoTag
 */
export function hasRepository(tracking, repoTag) {
    return (
        !tracking.ambiguous &&
        (repoTag === false
            ? tracking.repo === undefined
            : tracking.repo === repoTag)
    );
}

/**
 * Checks whether tracking is complete and belongs to this repository, which
 * makes the entity safe to update or delete.
 * @param {ReturnType<typeof readTracking>} tracking
 * @param {string|false} repoTag
 */
export function ownsTracking(tracking, repoTag) {
    return Boolean(
        tracking.source && tracking.hash && hasRepository(tracking, repoTag),
    );
}

/**
 * Rejects a source path, stable ID or user tags that would corrupt the
 * tracking tags.
 * @param {{source: string, id?: string, tags: {name: string}[]}} item
 */
export function checkTrackingInputs(item) {
    if (item.source !== item.source.trim()) {
        throw new Error("A sync source cannot begin or end with whitespace");
    }
    if (exceedsTagLength(item.source)) {
        throw new Error(
            `A sync source can have at most ${MAX_TAG_LENGTH} characters`,
        );
    }
    if (item.id !== undefined && exceedsTagLength(item.id)) {
        throw new Error(
            `A page id can have at most ${MAX_TAG_LENGTH} characters`,
        );
    }
    if (
        item.tags.some(({ name }) => RESERVED_TAGS.includes(name.toLowerCase()))
    ) {
        throw new Error(
            `Tags named ${tagList.format(RESERVED_TAGS)} are reserved`,
        );
    }
}

function contentHash(content) {
    return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

/**
 * Builds the complete tag list for a page or chapter.
 *
 * It holds the user's tags plus the source, a hash of the content, the
 * repository, the stable ID and the upload records of the page. The hash
 * changes with the content, so comparing tags detects every change.
 * @param {{source: string, id?: string, tags: {name: string, value: string}[], assetTags?: {name: string, value: string}[]}} item
 * @param {object} content The fields sent to BookStack.
 * @param {string|false} repoTag
 */
export function trackedTags(item, content, repoTag) {
    checkTrackingInputs(item);

    const tags = [
        ...item.tags,
        { name: TRACKING_TAGS.source, value: item.source },
        { name: TRACKING_TAGS.hash, value: contentHash(content) },
    ];
    if (repoTag !== false) {
        tags.push({ name: TRACKING_TAGS.repo, value: repoTag });
    }
    if (item.id !== undefined) {
        tags.push({ name: TRACKING_TAGS.id, value: item.id });
    }
    return [...tags, ...(item.assetTags ?? [])];
}
