import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { basename, extname, relative, sep } from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { minimatch } from "minimatch";
import { isWithin } from "../config/workspace.js";
import {
    DESTINATION,
    markdownDestinations,
    relativeDestination,
} from "./markdown-links.js";
import { KIND } from "./operations.js";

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
 * Pattern of the file extensions that attachments may have, which keeps
 * their record within the length of a BookStack tag value.
 */
export const ATTACHMENT_EXTENSION = /^[a-z0-9]{0,8}$/;

// The default upload limit of BookStack.
const MAX_FILE_KIB = 50_000;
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

function extensionOf(path) {
    return extname(path).slice(1).toLowerCase();
}

/**
 * @typedef {object} LocalAsset A file that a page links and the sync uploads.
 * @property {string} kind `KIND.image` or `KIND.attachment`.
 * @property {string} source Repository-relative path of the file.
 * @property {string} name File name, which an attachment keeps.
 * @property {string} key Hash of the source path, which identifies the file.
 * @property {string} hash Hash of the file contents.
 * @property {string} extension Lowercase extension.
 * @property {Buffer} bytes
 */

/**
 * Returns the repository path of a file, or fails when it resolves outside
 * the workspace or into Git metadata.
 * @param {string} path
 * @param {string} workspace Real path of the workspace.
 * @param {string} kind
 */
async function repositorySource(path, workspace, kind) {
    const canonical = isWithin(workspace, path) && (await realpath(path));
    if (!canonical || !isWithin(workspace, canonical)) {
        throw new Error(`${kind} resolves outside the workspace`);
    }

    const source = relative(workspace, canonical).split(sep).join("/");
    if (isGitMetadata(source)) {
        throw new Error(`${kind} resolves inside Git metadata`);
    }
    return { canonical, source };
}

/**
 * Checks that an image has the content its extension names, and that an
 * attachment has an extension its record can hold.
 */
async function checkContent(kind, extension, bytes) {
    if (kind === KIND.attachment && !ATTACHMENT_EXTENSION.test(extension)) {
        throw new Error(
            "attachment extension must be at most 8 letters or digits",
        );
    }
    if (
        kind === KIND.image &&
        (await fileTypeFromBuffer(bytes))?.mime !== IMAGE_TYPES[extension]
    ) {
        throw new Error("file contents do not match the image format");
    }
}

/**
 * Reads and validates a file for upload.
 *
 * Rejects files outside the workspace or in Git metadata, anything but a
 * regular file within the size limit, and images whose content does not
 * match their extension.
 * @param {string} path Absolute path of the file.
 * @param {string} workspace Real path of the workspace.
 * @param {string} kind `KIND.image` or `KIND.attachment`.
 * @returns {Promise<LocalAsset>}
 */
async function readAsset(path, workspace, kind) {
    const { canonical, source } = await repositorySource(path, workspace, kind);
    const extension = extensionOf(source);
    const file = await open(canonical, OPEN_FLAGS);
    try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_FILE_KIB * 1024) {
            throw new Error(
                `${kind} must be a regular file no larger than ${MAX_FILE_KIB} KiB`,
            );
        }

        const bytes = await file.readFile();
        await checkContent(kind, extension, bytes);
        return {
            kind,
            source,
            name: basename(source),
            key: sha256(source),
            hash: sha256(bytes),
            extension,
            bytes,
        };
    } finally {
        await file.close();
    }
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
 * Returns the repository path of a linked regular file inside the workspace
 * that matches the attachment globs. Anything else is left to the links.
 */
async function attachmentSource(path, workspace, globs) {
    let canonical;
    try {
        canonical = await realpath(path);
    } catch {
        return undefined;
    }
    if (!isWithin(workspace, canonical) || !(await stat(canonical)).isFile()) {
        return undefined;
    }

    const source = relative(workspace, canonical).split(sep).join("/");
    return isAttachment(source, globs) ? source : undefined;
}

/**
 * Lists the files a page uploads, as destinations with the kind of upload.
 * Images are relative image links in a supported format. Attachments are
 * relative links to files that match the attachment globs.
 */
async function uploadDestinations(markdown, file, workspace, globs) {
    const found = [];
    for (const image of markdownDestinations(markdown, DESTINATION.image)) {
        const path = relativeDestination(file, image.url);
        if (path && Object.hasOwn(IMAGE_TYPES, extensionOf(path))) {
            found.push({ destination: image, path, kind: KIND.image });
        }
    }

    if (globs.length === 0) {
        return found;
    }
    for (const link of markdownDestinations(markdown, DESTINATION.link)) {
        const path = relativeDestination(file, link.url);
        if (path && (await attachmentSource(path, workspace, globs))) {
            found.push({ destination: link, path, kind: KIND.attachment });
        }
    }
    return found;
}

/**
 * Reads the local files that a page uploads, as images or attachments.
 *
 * Each file is read once per kind, however often the page links it.
 * @param {string} markdown
 * @param {string} file Absolute path of the Markdown file.
 * @param {string} workspace Real path of the workspace.
 * @param {string[]} [attachmentGlobs] Globs of the files uploaded as
 *   attachments, relative to the workspace.
 * @returns {Promise<(import("./markdown-links.js").Destination & {asset: LocalAsset})[]>}
 */
export async function localAssets(
    markdown,
    file,
    workspace,
    attachmentGlobs = [],
) {
    const assets = new Map();
    const references = [];
    const found = await uploadDestinations(
        markdown,
        file,
        workspace,
        attachmentGlobs,
    );
    for (const { destination, path, kind } of found) {
        const id = `${kind}:${path}`;
        try {
            if (!assets.has(id)) {
                assets.set(id, await readAsset(path, workspace, kind));
            }
        } catch (error) {
            throw new Error(
                `Could not read ${kind} "${destination.url}": ${error.message}`,
            );
        }
        references.push({ ...destination, asset: assets.get(id) });
    }
    return references;
}
