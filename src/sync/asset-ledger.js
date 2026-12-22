import { randomUUID } from "node:crypto";
import { ATTACHMENT_EXTENSION_PATTERN, IMAGE_TYPES } from "./asset-formats.js";
import { KIND } from "./operations.js";
import { ASSET_TAGS } from "./tracking.js";

/**
 * Letter that starts the tag values of each kind of upload.
 */
const CODES = Object.freeze({
    [KIND.image]: "i",
    [KIND.attachment]: "a",
});

/**
 * The kinds of upload that a page records.
 */
export const ASSET_KINDS = Object.freeze(Object.keys(CODES));

const HASH = "[a-f0-9]{64}";
const NONCE = "[a-f0-9]{32}";
const EXTENSIONS = Object.freeze({
    [KIND.image]: `(${Object.keys(IMAGE_TYPES).join("|")})`,
    [KIND.attachment]: `(${ATTACHMENT_EXTENSION_PATTERN})`,
});

/**
 * Builds the tag value patterns of one kind. Each format carries its
 * version, which is `1` for all of them.
 */
function patternsOf(kind) {
    const code = CODES[kind];
    const extension = EXTENSIONS[kind];
    return {
        record: new RegExp(
            `^${code}1:(\\d+):(${HASH}):(${HASH}):${extension}:(${NONCE})$`,
        ),
        upload: new RegExp(
            `^${code}u1:(${HASH}):(${HASH}):${extension}:(${NONCE})$`,
        ),
        replacement: new RegExp(`^${code}r1:(\\d+)$`),
    };
}

const PATTERNS = Object.freeze(
    Object.fromEntries(ASSET_KINDS.map((kind) => [kind, patternsOf(kind)])),
);

function positiveId(text) {
    const id = Number(text);
    return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/**
 * @typedef {object} AssetRecord An upload of a page, as its ledger records
 *   it.
 * @property {string} kind `KIND.image` or `KIND.attachment`.
 * @property {number} id ID of the image or attachment.
 * @property {string} key Hash of the file's repository path.
 * @property {string} hash Hash of the file contents.
 * @property {string} extension
 * @property {string} nonce Unique part of the upload, which names images.
 */

/**
 * Reads the upload records of one kind from the `sync-asset` tags of a page.
 *
 * Malformed tags are ignored. An ID that appears twice is dropped, because
 * its record is ambiguous.
 * @param {string} kind
 * @param {{name: string, value: string}[]} [tags]
 * @returns {Map<number, AssetRecord>}
 */
export function assetRecords(kind, tags = []) {
    const records = new Map();
    const ambiguous = new Set();
    for (const { name, value } of tags) {
        const match =
            name === ASSET_TAGS.record
                ? PATTERNS[kind].record.exec(value)
                : null;
        const id = match ? positiveId(match[1]) : undefined;
        if (id === undefined) {
            continue;
        }

        if (records.has(id)) {
            ambiguous.add(id);
        }
        const [, , key, hash, extension, nonce] = match;
        records.set(id, { kind, id, key, hash, extension, nonce });
    }

    for (const id of ambiguous) {
        records.delete(id);
    }
    return records;
}

/**
 * @typedef {object} AssetIntent A pending new upload, or a pending
 *   replacement of the upload `replacementId`.
 * @property {string} kind
 * @property {string} [key] Source key of a new upload.
 * @property {string} [hash] Content hash of a new upload.
 * @property {string} [extension] Extension of a new upload.
 * @property {string} [nonce] Unique part of a new upload.
 * @property {number} [replacementId] ID of a replaced upload.
 */

/**
 * Reads the pending uploads and replacements of one kind from the
 * `sync-asset-pending` tags of a page.
 * @param {string} kind
 * @param {{name: string, value: string}[]} [tags]
 * @returns {AssetIntent[]}
 */
export function pendingAssets(kind, tags = []) {
    const patterns = PATTERNS[kind];
    const pending = new Map();
    for (const { name, value } of tags) {
        if (name !== ASSET_TAGS.pending) {
            continue;
        }

        const replacement = patterns.replacement.exec(value);
        const replacementId = replacement && positiveId(replacement[1]);
        if (replacementId) {
            pending.set(replacementId, { kind, replacementId });
        }

        const upload = patterns.upload.exec(value);
        if (upload) {
            const [, key, hash, extension, nonce] = upload;
            pending.set(nonce, { kind, key, hash, extension, nonce });
        }
    }
    return [...pending.values()];
}

/**
 * Creates the intent of a new upload with a unique nonce.
 * @param {{kind: string, key: string, hash: string, extension: string}} asset
 * @returns {AssetIntent}
 */
export function newAssetIntent({ kind, key, hash, extension }) {
    const nonce = randomUUID().replaceAll("-", "");
    return { kind, key, hash, extension, nonce };
}

/**
 * Builds the `sync-asset-pending` tag of an intent.
 * @param {AssetIntent} intent
 */
export function pendingAssetTag(intent) {
    const { kind, key, hash, extension, nonce, replacementId } = intent;
    const code = CODES[kind];
    const value =
        replacementId === undefined
            ? `${code}u1:${key}:${hash}:${extension}:${nonce}`
            : `${code}r1:${replacementId}`;
    return { name: ASSET_TAGS.pending, value };
}

/**
 * Builds the `sync-asset` tag that records an upload.
 * @param {AssetRecord} record
 */
export function assetTag({ kind, id, key, hash, extension, nonce }) {
    return {
        name: ASSET_TAGS.record,
        value: `${CODES[kind]}1:${id}:${key}:${hash}:${extension}:${nonce}`,
    };
}

/**
 * Checks whether the tags of a page still hold exactly this upload record.
 * @param {{name: string, value: string}[]|undefined} tags
 * @param {AssetRecord} record
 */
export function isRecorded(tags, record) {
    const current = assetRecords(record.kind, tags).get(record.id);
    return (
        current !== undefined &&
        assetTag(current).value === assetTag(record).value
    );
}
