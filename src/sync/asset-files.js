import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { isGitMetadata, isMissingPath, isWithin } from "../config/workspace.js";
import {
    IMAGE_TYPES,
    isAttachment,
    isAttachmentExtension,
    MAX_ATTACHMENT_EXTENSION,
    sha256,
} from "./asset-formats.js";
import {
    codeBlocks,
    DESTINATION,
    markdownDestinations,
    relativeDestination,
} from "./markdown-links.js";
import { KIND } from "./operations.js";
import { repoPath } from "./target-run.js";

// The default upload limit of BookStack.
const MAX_FILE_KIB = 50_000;
// An animated PNG is a PNG file, but has a media type of its own.
const ANIMATED_PNG = "image/apng";
const MERMAID = "mermaid";
const DIAGRAM_ALT = "Diagram";
const OPEN_FLAGS =
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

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
 * @property {Buffer} [bytes] The contents of a file.
 * @property {() => Promise<Buffer>} [render] Renders a diagram, which has no
 *   file.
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
 * Returns the media type of an image from its content.
 */
async function imageType(bytes) {
    const mime = (await fileTypeFromBuffer(bytes))?.mime;
    return mime === ANIMATED_PNG ? IMAGE_TYPES.png : mime;
}

/**
 * Checks that an image has the content its extension names, and that an
 * attachment has an extension its record can hold.
 */
async function checkContent(kind, extension, bytes) {
    if (kind === KIND.attachment && !isAttachmentExtension(extension)) {
        throw new Error(
            `attachment extension must be at most ${MAX_ATTACHMENT_EXTENSION} letters or digits`,
        );
    }
    if (
        kind === KIND.image &&
        (await imageType(bytes)) !== IMAGE_TYPES[extension]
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
 * Returns the repository path of a linked regular file inside the workspace
 * that matches the attachment globs. A missing file or anything else is left
 * to the links.
 */
async function attachmentSource(path, workspace, globs) {
    let canonical;
    try {
        canonical = await realpath(path);
    } catch (error) {
        if (isMissingPath(error)) {
            return undefined;
        }
        throw error;
    }
    if (!isWithin(workspace, canonical) || !(await stat(canonical)).isFile()) {
        return undefined;
    }

    const source = repoPath(workspace, canonical);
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
 * Returns the Mermaid diagrams of a page as images that are rendered.
 *
 * A diagram is identified by its position on the page, so a changed diagram
 * replaces its image. Its source stands in for the content, so an unchanged
 * diagram is never rendered again.
 * @param {string} markdown
 * @param {string} pageSource Repository path of the Markdown file.
 * @param {{render: (source: string) => Promise<Buffer>}} diagrams
 */
function mermaidDiagrams(markdown, pageSource, diagrams) {
    return codeBlocks(markdown, MERMAID, DIAGRAM_ALT).map((block, index) => {
        const source = `${pageSource}#diagram-${index + 1}`;
        const asset = {
            kind: KIND.image,
            source,
            name: `diagram-${index + 1}.png`,
            key: sha256(source),
            hash: sha256(block.code),
            extension: "png",
            render: () =>
                diagrams.render(block.code).catch((error) => {
                    throw new Error(
                        `Could not render diagram ${index + 1}: ${error.message}`,
                    );
                }),
        };
        return { ...block, asset };
    });
}

/**
 * Reads the local files that a page uploads, as images or attachments, and
 * its Mermaid diagrams when a renderer is configured.
 *
 * Each file is read once per kind, however often the page links it.
 * @param {string} markdown
 * @param {string} file Absolute path of the Markdown file.
 * @param {string} workspace Real path of the workspace.
 * @param {object} [options]
 * @param {string[]} [options.attachments] Globs of the files uploaded as
 *   attachments, relative to the workspace.
 * @param {{render: Function}} [options.diagrams] Renders Mermaid diagrams.
 * @param {string} [options.pageSource] Repository path of the Markdown file,
 *   which names its diagrams.
 * @returns {Promise<(import("./markdown-links.js").Destination & {asset: LocalAsset})[]>}
 */
export async function localAssets(markdown, file, workspace, options = {}) {
    const { attachments = [], diagrams, pageSource } = options;
    const assets = new Map();
    const references = diagrams
        ? mermaidDiagrams(markdown, pageSource, diagrams)
        : [];
    const found = await uploadDestinations(
        markdown,
        file,
        workspace,
        attachments,
    );
    for (const { destination, path, kind } of found) {
        const id = `${kind}:${path}`;
        try {
            if (!assets.has(id)) {
                assets.set(id, await readAsset(path, workspace, kind));
            }
        } catch (error) {
            throw new Error(
                `Could not read ${kind} "${destination.url}": ${error.code ?? error.message}`,
            );
        }
        references.push({ ...destination, asset: assets.get(id) });
    }
    return references;
}
