import { createHash } from "node:crypto";
import { minimatch } from "minimatch";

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
 * Longest file extension of an attachment, which keeps its record within the
 * length of a BookStack tag value.
 */
export const MAX_ATTACHMENT_EXTENSION = 8;

/**
 * Pattern of an attachment extension, for building the record patterns.
 */
export const ATTACHMENT_EXTENSION_PATTERN = `[a-z0-9]{0,${MAX_ATTACHMENT_EXTENSION}}`;

const ATTACHMENT_EXTENSION = new RegExp(`^${ATTACHMENT_EXTENSION_PATTERN}$`);

/**
 * Checks whether an attachment can have this extension.
 * @param {string} extension Lowercase, without the dot.
 */
export function isAttachmentExtension(extension) {
    return ATTACHMENT_EXTENSION.test(extension);
}

/**
 * Checks whether a repository path matches one of the attachment globs.
 * @param {string} source
 * @param {string[]} globs
 */
export function isAttachment(source, globs) {
    return globs.some((glob) => minimatch(source, glob, { dot: true }));
}

/**
 * Returns the SHA-256 hash of a text or file content as hex.
 * @param {string|Buffer} value
 */
export function sha256(value) {
    return createHash("sha256").update(value).digest("hex");
}

/**
 * Checks whether a text links to a URL exactly. A longer URL that starts with
 * it, such as `/attachments/12` for `/attachments/1`, does not count.
 * @param {string} text
 * @param {string} url
 */
export function mentionsUrl(text, url) {
    const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`${escaped}(?![\\w-])`).test(text);
}
