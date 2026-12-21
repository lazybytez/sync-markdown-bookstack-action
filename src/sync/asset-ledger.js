import { randomUUID } from "node:crypto";
import { IMAGE_TYPES } from "./asset-formats.js";
import { KIND } from "./operations.js";
import { ASSET_TAGS } from "./tracking.js";

/**
 * Letter that starts the tag values of each kind of upload.
 */
const CODES = Object.freeze({
    [KIND.image]: "i",
});

/**
 * The kinds of upload that a page records.
 */
export const ASSET_KINDS = Object.freeze(Object.keys(CODES));

const HASH = "[a-f0-9]{64}";
const NONCE = "[a-f0-9]{32}";
const EXTENSIONS = Object.freeze({
    [KIND.image]: `(${Object.keys(IMAGE_TYPES).join("|")})`,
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
 * @property {string} kind `KIND.image`.
 * @property {number} id ID of the image.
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
 * @typedef {object} AssetIntent A new upload before BookStack assigned its
 *   ID.
 * @property {string} kind
 * @property {string} key Source key of the upload.
 * @property {string} hash Content hash of the upload.
 * @property {string} extension
 * @property {string} nonce Unique part of the upload.
 */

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
 * Builds the `sync-asset` tag that records an upload.
 * @param {AssetRecord} record
 */
export function assetTag({ kind, id, key, hash, extension, nonce }) {
    return {
        name: ASSET_TAGS.record,
        value: `${CODES[kind]}1:${id}:${key}:${hash}:${extension}:${nonce}`,
    };
}
