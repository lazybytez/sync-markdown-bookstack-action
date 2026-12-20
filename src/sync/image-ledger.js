import { randomUUID } from "node:crypto";
import { IMAGE_TYPES } from "./image-files.js";
import { ASSET_TAGS } from "./tracking.js";

/**
 * Gallery type of the images the sync uploads.
 */
export const GALLERY_TYPE = "gallery";

/**
 * Prefixes of the tag values, each with its format version.
 */
const FORMAT = Object.freeze({
    record: "i1",
    upload: "u1",
    replacement: "r1",
});

const HASH = "[a-f0-9]{64}";
const NONCE = "[a-f0-9]{32}";
const EXTENSION = `(${Object.keys(IMAGE_TYPES).join("|")})`;
const RECORD_PATTERN = new RegExp(
    `^${FORMAT.record}:(\\d+):(${HASH}):(${HASH}):${EXTENSION}:(${NONCE})$`,
);
const UPLOAD_PATTERN = new RegExp(
    `^${FORMAT.upload}:(${HASH}):(${HASH}):${EXTENSION}:(${NONCE})$`,
);
const REPLACEMENT_PATTERN = new RegExp(`^${FORMAT.replacement}:(\\d+)$`);

function positiveId(text) {
    const id = Number(text);
    return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/**
 * @typedef {object} ImageRecord An upload of a page, as its ledger records it.
 * @property {number} id Gallery image ID.
 * @property {string} key Hash of the image's repository path.
 * @property {string} hash Hash of the image contents.
 * @property {string} extension A key of IMAGE_TYPES.
 * @property {string} nonce Unique part of the gallery name.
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
        const match =
            name === ASSET_TAGS.record ? RECORD_PATTERN.exec(value) : null;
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
 * Reads the pending uploads and replacements from the
 * `sync-asset-pending` tags of a page.
 * @param {{name: string, value: string}[]} [tags]
 * @returns {ImageIntent[]}
 */
export function pendingImages(tags = []) {
    const pending = new Map();
    for (const { name, value } of tags) {
        if (name !== ASSET_TAGS.pending) {
            continue;
        }

        const replacement = REPLACEMENT_PATTERN.exec(value);
        const replacementId = replacement && positiveId(replacement[1]);
        if (replacementId) {
            pending.set(replacementId, { replacementId });
        }

        const upload = UPLOAD_PATTERN.exec(value);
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
    const value =
        replacementId === undefined
            ? `${FORMAT.upload}:${key}:${hash}:${extension}:${nonce}`
            : `${FORMAT.replacement}:${replacementId}`;
    return { name: ASSET_TAGS.pending, value };
}

/**
 * Builds the `sync-asset` tag that records an upload.
 * @param {ImageRecord} record
 */
export function imageTag({ id, key, hash, extension, nonce }) {
    return {
        name: ASSET_TAGS.record,
        value: `${FORMAT.record}:${id}:${key}:${hash}:${extension}:${nonce}`,
    };
}

/**
 * Returns the gallery name of an upload, which is unique per intent.
 * @param {{extension: string, nonce: string}} record
 */
export function imageName({ extension, nonce }) {
    return `sync-${nonce}.${extension}`;
}

/**
 * Checks whether a gallery image is the upload that a record describes.
 * ID, name, page and image type must all match.
 * @param {object} image A gallery image from BookStack.
 * @param {{id: number, extension: string, nonce: string}} record
 * @param {number} pageId
 */
export function matchesImage(image, record, pageId) {
    return (
        image?.id === record.id &&
        image.uploaded_to === pageId &&
        image.type === GALLERY_TYPE &&
        image.name === imageName(record)
    );
}

/**
 * Checks whether a gallery image has an HTTP(S) URL without credentials,
 * which Markdown can link to.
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
 * @param {{id: number, extension: string, nonce: string}} record
 * @param {number} pageId
 */
export function isRecordedUpload(image, record, pageId) {
    return matchesImage(image, record, pageId) && hasLinkableUrl(image);
}
