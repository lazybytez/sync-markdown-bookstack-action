import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, extname } from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { isGitMetadata, isWithin } from "../config/workspace.js";
import { IMAGE_TYPES, sha256 } from "./asset-formats.js";
import {
    DESTINATION,
    markdownDestinations,
    relativeDestination,
} from "./markdown-links.js";
import { KIND } from "./operations.js";
import { repoPath } from "./target-run.js";

// The default upload limit of BookStack.
const MAX_FILE_KIB = 50_000;
const OPEN_FLAGS =
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function extensionOf(path) {
    return extname(path).slice(1).toLowerCase();
}

/**
 * @typedef {object} LocalAsset A file that a page links and the sync uploads.
 * @property {string} kind `KIND.image`.
 * @property {string} source Repository-relative path of the file.
 * @property {string} name File name.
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

    const source = repoPath(workspace, canonical);
    if (isGitMetadata(source)) {
        throw new Error(`${kind} resolves inside Git metadata`);
    }
    return { canonical, source };
}

/**
 * Checks that an image has the content its extension names.
 */
async function checkContent(kind, extension, bytes) {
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
 * @param {string} kind `KIND.image`.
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
 * Lists the files a page uploads, as destinations with the kind of upload.
 * Images are relative image links in a supported format.
 */
function uploadDestinations(markdown, file) {
    const found = [];
    for (const image of markdownDestinations(markdown, DESTINATION.image)) {
        const path = relativeDestination(file, image.url);
        if (path && Object.hasOwn(IMAGE_TYPES, extensionOf(path))) {
            found.push({ destination: image, path, kind: KIND.image });
        }
    }
    return found;
}

/**
 * Reads the local images that a page uploads.
 *
 * Each file is read once, however often the page links it.
 * @param {string} markdown
 * @param {string} file Absolute path of the Markdown file.
 * @param {string} workspace Real path of the workspace.
 * @returns {Promise<(import("./markdown-links.js").Destination & {asset: LocalAsset})[]>}
 */
export async function localAssets(markdown, file, workspace) {
    const assets = new Map();
    const references = [];
    const found = uploadDestinations(markdown, file);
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
