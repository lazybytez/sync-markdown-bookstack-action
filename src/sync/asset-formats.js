import { createHash } from "node:crypto";

/**
 * Image formats the sync uploads, by file extension, with their media type.
 * These are the formats that the BookStack gallery accepts.
 */
export const IMAGE_TYPES = Object.freeze({
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    avif: "image/avif",
});

/**
 * Returns the SHA-256 hash of a text or file content as hex.
 * @param {string|Buffer} value
 */
export function sha256(value) {
    return createHash("sha256").update(value).digest("hex");
}
