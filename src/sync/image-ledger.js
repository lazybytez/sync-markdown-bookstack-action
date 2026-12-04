import { randomUUID } from "node:crypto";

/**
 * Tag that records one upload of a page.
 */
export const ASSET_TAG = "sync-asset";
/**
 * Tag that announces an upload or replacement before its bytes are sent, so
 * an interrupted run can finish it.
 */
export const PENDING_ASSET_TAG = "sync-asset-pending";

const EXTENSIONS = "jpg|jpeg|png|gif|webp|avif";
const ASSET_PATTERN = new RegExp(
    `^(?:i1|i2):(\\d+):([a-f0-9]{64}):([a-f0-9]{64}):(${EXTENSIONS})(?::([a-f0-9]{32}))?$`,
);
const UPLOAD_INTENT_PATTERN = new RegExp(
    `^p1:([a-f0-9]{64}):([a-f0-9]{64}):(${EXTENSIONS}):([a-f0-9]{32})$`,
);
const REPLACEMENT_INTENT_PATTERN = /^p2:(\d+)$/;

function positiveId(text) {
    const id = Number(text);
    return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/**
 * @typedef {object} ImageRecord
 * @property {number} id Gallery image ID.
 * @property {string} key Hash of the image's repository path.
 * @property {string} hash Hash of the image contents.
 * @property {string} extension
 * @property {string} [nonce] Unique part of the gallery name.
 */

/**
 * Reads the upload records from the `sync-asset` tags of a page.
 *
 * Malformed tags are ignored. An ID that appears twice is dropped, because
 * its record is ambiguous.
 * @param {{name: string, value: string}[]} [tags]
 * @returns {Map<number, ImageRecord>}
 */
export function imageRecords(tags = []) {
    const records = new Map();
    const ambiguous = new Set();
    for (const { name, value } of tags) {
        const match = name === ASSET_TAG ? ASSET_PATTERN.exec(value) : null;
        const id = match ? positiveId(match[1]) : undefined;
        if (id === undefined) {
            continue;
        }
        if (records.has(id)) {
            ambiguous.add(id);
        }
        const [, , key, hash, extension, nonce] = match;
        records.set(id, { id, key, hash, extension, nonce });
    }
    for (const id of ambiguous) {
        records.delete(id);
    }
    return records;
}

/**
 * @typedef {object} ImageIntent A pending new upload, or a pending
 *   replacement of the gallery image `replacementId`.
 * @property {string} [key] Source key of a new upload.
 * @property {string} [hash] Content hash of a new upload.
 * @property {string} [extension] Extension of a new upload.
 * @property {string} [nonce] Unique gallery name part of a new upload.
 * @property {number} [replacementId] Gallery ID of a replacement.
 */

/**
 * Reads the pending upload and replacement intents of a page.
 * @param {{name: string, value: string}[]} [tags]
 * @returns {ImageIntent[]}
 */
export function pendingImages(tags = []) {
    const pending = new Map();
    for (const { name, value } of tags) {
        if (name !== PENDING_ASSET_TAG) {
            continue;
        }
        const replacement = REPLACEMENT_INTENT_PATTERN.exec(value);
        if (replacement) {
            const replacementId = positiveId(replacement[1]);
            if (replacementId !== undefined) {
                pending.set(replacementId, { replacementId });
            }
            continue;
        }
        const upload = UPLOAD_INTENT_PATTERN.exec(value);
        if (upload) {
            const [, key, hash, extension, nonce] = upload;
            pending.set(nonce, { key, hash, extension, nonce });
        }
    }
    return [...pending.values()];
}

/**
 * Creates the intent of a new upload with a unique gallery name.
 * @param {{key: string, hash: string, extension: string}} image
 * @returns {ImageIntent}
 */
export function newImageIntent({ key, hash, extension }) {
    return { key, hash, extension, nonce: randomUUID().replaceAll("-", "") };
}

/**
 * Builds the `sync-asset-pending` tag of an intent.
 * @param {ImageIntent} intent
 */
export function pendingImageTag({
    key,
    hash,
    extension,
    nonce,
    replacementId,
}) {
    return {
        name: PENDING_ASSET_TAG,
        value:
            replacementId === undefined
                ? `p1:${key}:${hash}:${extension}:${nonce}`
                : `p2:${replacementId}`,
    };
}

/**
 * Builds the `sync-asset` tag that records an upload.
 * @param {ImageRecord} record
 */
export function imageTag({ id, key, hash, extension, nonce }) {
    return {
        name: ASSET_TAG,
        value: nonce
            ? `i2:${id}:${key}:${hash}:${extension}:${nonce}`
            : `i1:${id}:${key}:${hash}:${extension}`,
    };
}

/**
 * Returns the gallery name of an upload.
 *
 * The name is unique per intent. Older uploads without a nonce are named
 * after their source.
 * @param {{key: string, extension: string, nonce?: string}} record
 */
export function imageName({ key, extension, nonce }) {
    return `sync-${nonce ?? key.slice(0, 32)}.${extension}`;
}

/**
 * Checks whether a gallery image is the upload that a record describes.
 *
 * ID, name, page and image type must all match.
 * @param {object} image A gallery image from BookStack.
 * @param {{id: number, key: string, extension: string, nonce?: string}} record
 * @param {number} pageId
 */
export function matchesImage(image, record, pageId) {
    return (
        image?.id === record.id &&
        image.uploaded_to === pageId &&
        image.type === "gallery" &&
        image.name === imageName(record)
    );
}

/**
 * Checks whether a gallery image has an HTTP(S) URL without credentials, which
 * Markdown can link to.
 * @param {object} image
 */
export function hasLinkableUrl(image) {
    const url = URL.parse(image?.url ?? "");
    return (
        url !== null &&
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password
    );
}

/**
 * Checks whether a gallery image is a recorded upload that Markdown can link
 * to.
 * @param {object} image
 * @param {{id: number, key: string, extension: string, nonce?: string}} record
 * @param {number} pageId
 */
export function isRecordedUpload(image, record, pageId) {
    return matchesImage(image, record, pageId) && hasLinkableUrl(image);
}
