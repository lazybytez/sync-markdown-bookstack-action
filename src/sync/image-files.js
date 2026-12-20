import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { extname, relative, sep } from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { isWithin } from "../config/workspace.js";
import {
    DESTINATION,
    markdownDestinations,
    relativeDestination,
} from "./markdown-links.js";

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
const MAX_IMAGE_KIB = 50_000;
const OPEN_FLAGS =
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function sha256(value) {
    return createHash("sha256").update(value).digest("hex");
}

function isGitMetadata(source) {
    return source
        .split("/")
        .some((segment) => segment.toLowerCase() === ".git");
}

/**
 * @typedef {object} LocalImage
 * @property {string} source Repository-relative path of the image file.
 * @property {string} key Hash of the source path, which identifies the image.
 * @property {string} hash Hash of the file contents.
 * @property {string} extension
 * @property {Buffer} bytes
 */

/**
 * Reads and validates an image file for upload.
 *
 * Rejects files outside the workspace or in Git metadata, anything but a
 * regular file within the size limit, and content that does not match the
 * extension.
 * @param {string} path Absolute path of the image.
 * @param {string} workspace Real path of the workspace.
 * @param {string} extension Lowercase extension, a key of IMAGE_TYPES.
 * @returns {Promise<LocalImage>}
 */
async function readImage(path, workspace, extension) {
    const canonical = isWithin(workspace, path) && (await realpath(path));
    if (!canonical || !isWithin(workspace, canonical)) {
        throw new Error("image resolves outside the workspace");
    }
    const source = relative(workspace, canonical).split(sep).join("/");
    if (isGitMetadata(source)) {
        throw new Error("image resolves inside Git metadata");
    }
    const file = await open(canonical, OPEN_FLAGS);
    try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_IMAGE_KIB * 1024) {
            throw new Error(
                `image must be a regular file no larger than ${MAX_IMAGE_KIB} KiB`,
            );
        }
        const bytes = await file.readFile();
        if (
            (await fileTypeFromBuffer(bytes))?.mime !== IMAGE_TYPES[extension]
        ) {
            throw new Error("file contents do not match the image format");
        }
        return {
            source,
            key: sha256(source),
            hash: sha256(bytes),
            extension,
            bytes,
        };
    } finally {
        await file.close();
    }
}

function imageExtension(path) {
    const extension = extname(path).slice(1).toLowerCase();
    return Object.hasOwn(IMAGE_TYPES, extension) ? extension : undefined;
}

/**
 * Reads the local images that a page links to.
 *
 * Only relative links to supported formats count. Each file is read once.
 * @param {string} markdown
 * @param {string} file Absolute path of the Markdown file.
 * @param {string} workspace Real path of the workspace.
 * @returns {Promise<(ReturnType<typeof markdownDestinations>[number] & {image: LocalImage})[]>}
 */
export async function localImages(markdown, file, workspace) {
    const images = new Map();
    const references = [];
    for (const destination of markdownDestinations(
        markdown,
        DESTINATION.image,
    )) {
        const path = relativeDestination(file, destination.url);
        const extension = path && imageExtension(path);
        if (!extension) {
            continue;
        }
        try {
            if (!images.has(path)) {
                images.set(path, await readImage(path, workspace, extension));
            }
        } catch (error) {
            throw new Error(
                `Could not read image "${destination.url}": ${error.message}`,
            );
        }
        references.push({ ...destination, image: images.get(path) });
    }
    return references;
}
