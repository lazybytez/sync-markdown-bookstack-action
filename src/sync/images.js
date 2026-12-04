import { syncPage } from "./content-sync.js";
import { IMAGE_TYPES, localImages } from "./image-files.js";
import {
    imageName,
    imageRecords,
    imageTag,
    isRecordedUpload,
} from "./image-ledger.js";
import { rewriteDestinations } from "./markdown-links.js";
import { findPage } from "./matching.js";
import { ownsTracking, readTracking } from "./tracking.js";

const DRY_RUN_URL = "https://bookstack.invalid/dry-run/";

/**
 * @typedef {object} Upload
 * @property {{id: number, key: string, hash: string, extension: string}} record
 *   The ledger entry of the upload.
 * @property {object} image The gallery image from BookStack.
 */

/**
 * Returns the upload records of a page that this repository tracks.
 */
function recordedUploads(existing, repoTag) {
    return existing && ownsTracking(readTracking(existing), repoTag)
        ? imageRecords(existing.tags)
        : new Map();
}

/**
 * Loads the recorded uploads that still exist unchanged in the page gallery.
 * @returns {Promise<Map<number, Upload>>}
 */
async function loadUploads(client, pageId, records) {
    if (records.size === 0) {
        return new Map();
    }
    const gallery = await client.list(
        `/image-gallery?filter%5Buploaded_to%5D=${pageId}`,
    );
    const images = new Map(gallery.map((image) => [image.id, image]));
    const uploads = new Map();
    for (const [id, record] of records) {
        if (isRecordedUpload(images.get(id), record, pageId)) {
            uploads.set(id, { record, image: images.get(id) });
        }
    }
    return uploads;
}

/**
 * Uploads a local image to the page gallery.
 *
 * A dry run uploads nothing and returns a placeholder URL.
 * @returns {Promise<Upload|{image: {url: string}}>}
 */
async function uploadImage({ client, pageId, perform, dryRun }, local) {
    const name = imageName(local);
    const body = new FormData();
    body.set("type", "gallery");
    body.set("name", name);
    body.set("uploaded_to", String(pageId));
    body.set(
        "image",
        new Blob([local.bytes], { type: IMAGE_TYPES[local.extension] }),
        name,
    );
    const image = await perform(
        { status: "created", kind: "image", source: local.source, name },
        () => client.request("POST", "/image-gallery", { body }),
    );
    if (dryRun) {
        return { image: { url: `${DRY_RUN_URL}${name}` } };
    }
    const { key, hash, extension } = local;
    const record = { id: image?.id, key, hash, extension };
    if (
        !Number.isSafeInteger(record.id) ||
        !isRecordedUpload(image, record, pageId)
    ) {
        throw new Error(
            `BookStack did not return a valid gallery image for "${local.source}"`,
        );
    }
    return { record, image };
}

function findUpload(uploads, local) {
    return [...uploads.values()].find(
        ({ record }) => record.key === local.key && record.hash === local.hash,
    );
}

/**
 * Links every local image to an upload and rewrites the Markdown.
 *
 * An unchanged upload of the same file is reused. Otherwise the file is
 * uploaded, at most once per page.
 * @returns {Promise<string>} The Markdown with the rewritten links.
 */
async function bindImages(context, markdown, references) {
    const urls = new Map();
    for (const { image: local } of references) {
        if (urls.has(local.key)) {
            continue;
        }
        const upload =
            findUpload(context.uploads, local) ??
            (await uploadImage(context, local));
        if (upload.record) {
            context.uploads.set(upload.record.id, upload);
        }
        urls.set(local.key, upload.image.url);
    }
    const links = references.map(({ image, ...link }) => ({
        ...link,
        url: urls.get(image.key),
    }));
    return rewriteDestinations(markdown, links);
}

/**
 * Returns the uploads that the synced Markdown no longer links to.
 */
function unusedUploads(uploads, markdown) {
    return [...uploads.values()]
        .filter(({ image }) => !markdown.includes(image.url))
        .map(({ record }) => record);
}

/**
 * Syncs a page and uploads the local images it links to.
 *
 * The page links to the uploads, and `sync-asset` tags record them. A new
 * page is created first, because uploads must belong to a page.
 * @param {object} options The options of syncPage, plus the ones below.
 * @param {string} options.file Absolute path of the Markdown file.
 * @param {string} options.workspace Real path of the workspace.
 * @param {boolean} options.dryRun
 * @returns {Promise<{status: string, id: number|string, markdown?: string, unusedImages?: object[]}>}
 *   The sync result, the synced Markdown and the records of uploads the page
 *   no longer uses.
 */
export async function syncPageWithImages(options) {
    const { client, inventory, page, file, workspace, repoTag } = options;
    const references = await localImages(page.markdown, file, workspace);
    let match = await findPage(options);
    const records = recordedUploads(match.existing, repoTag);
    if (references.length === 0 && records.size === 0) {
        return syncPage({ ...options, match });
    }

    const created = match.existing === undefined;
    if (created) {
        const { id } = await syncPage({ ...options, match });
        match = {
            existing: inventory.pages.find((entry) => entry.id === id),
            adopted: false,
        };
    }
    const pageId = match.existing.id;
    const context = {
        ...options,
        pageId,
        uploads: await loadUploads(client, pageId, records),
    };
    const markdown = await bindImages(context, page.markdown, references);
    const result = await syncPage({
        ...options,
        page: { ...page, markdown },
        match,
        assetTags: [...context.uploads.values()].map(({ record }) =>
            imageTag(record),
        ),
    });
    return {
        ...result,
        status: created ? "created" : result.status,
        unusedImages: unusedUploads(context.uploads, markdown),
        markdown,
    };
}
