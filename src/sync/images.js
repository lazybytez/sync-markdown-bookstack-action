import { findPage, syncPage } from "./content-sync.js";
import { IMAGE_TYPES, localImages } from "./image-files.js";
import {
    GALLERY_TYPE,
    hasLinkableUrl,
    imageName,
    imageRecords,
    imageTag,
    isRecordedUpload,
    matchesImage,
    newImageIntent,
    pendingImages,
    pendingImageTag,
} from "./image-ledger.js";
import { rewriteDestinations } from "./markdown-links.js";
import { ENDPOINTS, KIND, STATUS } from "./operations.js";
import { ownsTracking, readTracking } from "./tracking.js";

// A dry run uploads nothing, so planned images link to this placeholder.
const DRY_RUN_URL = "https://bookstack.invalid/dry-run/";

/**
 * @typedef {import("./image-ledger.js").ImageRecord} ImageRecord
 * @typedef {import("./image-ledger.js").ImageIntent} ImageIntent
 * @typedef {import("./image-files.js").LocalImage} LocalImage
 */

/**
 * @typedef {object} Upload
 * @property {ImageRecord} record
 * @property {object} image The gallery image from BookStack.
 */

/**
 * @typedef {object} ImageContext
 * @property {{request: Function, list: Function}} client
 * @property {number} pageId
 * @property {object} existing The inventory entry of the page.
 * @property {{source: string}} page
 * @property {string|false} repoTag
 * @property {import("./content-sync.js").Perform} perform
 * @property {boolean} dryRun
 * @property {Map<number, ImageRecord>} recorded The ledger of the page when
 *   the sync started.
 * @property {ImageIntent[]} pending
 * @property {Map<number, Upload>} uploads The uploads the page has, updated
 *   as images are uploaded or replaced.
 */

/**
 * Returns the upload records and pending intents of a page that this
 * repository tracks. The ledger of any other page is not trusted.
 */
function ownLedger(existing, repoTag) {
    const owned = existing && ownsTracking(readTracking(existing), repoTag);
    const tags = owned ? existing.tags : [];
    return { recorded: imageRecords(tags), pending: pendingImages(tags) };
}

function isPendingReplacement(pending, id) {
    return pending.some(({ replacementId }) => replacementId === id);
}

/**
 * Returns the gallery image that an interrupted run uploaded for a pending
 * intent, if there is one. Fails when the upload is ambiguous or cannot be
 * linked.
 * @param {object[]} gallery
 * @param {ImageIntent} intent
 * @param {number} pageId
 */
function pendingUpload(gallery, intent, pageId) {
    const matches = gallery.filter(
        (image) =>
            Number.isSafeInteger(image.id) &&
            matchesImage(image, { ...intent, id: image.id }, pageId),
    );
    if (matches.length > 1 || (matches[0] && !hasLinkableUrl(matches[0]))) {
        throw new Error(
            "BookStack returned an ambiguous gallery upload for a pending image",
        );
    }
    return matches[0];
}

/**
 * Returns the uploads of a page that still exist in its gallery.
 *
 * Besides the recorded uploads, this finds uploads that an interrupted run
 * announced but never recorded.
 * @param {object[]} gallery The gallery images of the page.
 * @param {number} pageId
 * @param {Map<number, ImageRecord>} recorded
 * @param {ImageIntent[]} pending
 * @returns {Map<number, Upload>}
 */
function collectUploads(gallery, pageId, recorded, pending) {
    const images = new Map(gallery.map((image) => [image.id, image]));
    const uploads = new Map();
    for (const [id, record] of recorded) {
        if (isRecordedUpload(images.get(id), record, pageId)) {
            uploads.set(id, { record, image: images.get(id) });
        }
    }

    const newUploads = pending.filter(
        ({ replacementId }) => replacementId === undefined,
    );
    for (const intent of newUploads) {
        const image = pendingUpload(gallery, intent, pageId);
        if (image && !uploads.has(image.id)) {
            uploads.set(image.id, {
                record: { ...intent, id: image.id },
                image,
            });
        }
    }
    return uploads;
}

async function loadUploads(client, pageId, recorded, pending) {
    if (recorded.size === 0 && pending.length === 0) {
        return new Map();
    }

    const gallery = await client.list(
        `${ENDPOINTS.image}?filter%5Buploaded_to%5D=${pageId}`,
    );
    return collectUploads(gallery, pageId, recorded, pending);
}

/**
 * Saves an intent in the page tags before any image bytes are sent, so an
 * interrupted run can finish it. A dry run writes nothing.
 * @param {ImageContext} context
 * @param {ImageIntent} intent
 */
async function persistIntent(context, intent) {
    const { client, existing, page, perform, dryRun } = context;
    if (dryRun) {
        return;
    }

    const tags = [...existing.tags, pendingImageTag(intent)];
    const operation = {
        status: STATUS.updated,
        kind: KIND.page,
        source: page.source,
        id: existing.id,
    };
    await perform(operation, () =>
        client.request("PUT", `${ENDPOINTS.page}/${existing.id}`, {
            body: { tags },
        }),
    );
    existing.tags = tags;
}

function imageForm(context, local, name, previous) {
    const body = new FormData();
    body.set("name", name);
    if (previous) {
        body.set("_method", "PUT");
    } else {
        body.set("type", GALLERY_TYPE);
        body.set("uploaded_to", String(context.pageId));
    }

    const file = new Blob([local.bytes], {
        type: IMAGE_TYPES[local.extension],
    });
    body.set("image", file, name);
    return body;
}

/**
 * Uploads a local image to the page gallery, or replaces `previous` in place.
 *
 * A dry run sends nothing and returns `previous` or a placeholder.
 * @param {ImageContext} context
 * @param {LocalImage} local
 * @param {{key: string, extension: string, nonce: string}} record
 * @param {object} [previous] The gallery image to replace.
 */
async function sendImage(context, local, record, previous) {
    const { client, pageId, perform, dryRun } = context;
    const name = imageName(record);
    const body = imageForm(context, local, name, previous);
    const operation = {
        status: previous ? STATUS.updated : STATUS.created,
        kind: KIND.image,
        source: local.source,
        name,
    };
    const path = previous
        ? `${ENDPOINTS.image}/${previous.id}`
        : ENDPOINTS.image;
    const image = await perform(operation, () =>
        client.request("POST", path, { body }),
    );
    if (dryRun) {
        return previous ?? { url: `${DRY_RUN_URL}${name}` };
    }

    const id = previous?.id ?? image?.id;
    if (
        !Number.isSafeInteger(image?.id) ||
        !isRecordedUpload(image, { ...record, id }, pageId)
    ) {
        throw new Error(
            `BookStack did not return a valid gallery image for "${local.source}"`,
        );
    }
    return image;
}

/**
 * Reads the page again and checks that this repository still tracks it for
 * the same source, with the same record of the upload.
 * @param {ImageContext} context
 * @param {ImageRecord} record
 */
async function reloadOwnedPage(context, record) {
    const { client, pageId, repoTag, existing } = context;
    const current = await client.request("GET", `${ENDPOINTS.page}/${pageId}`);
    const tracking = current ? readTracking(current) : {};
    const currentRecord = imageRecords(current?.tags).get(record.id);
    const unchanged =
        current?.id === pageId &&
        ownsTracking(tracking, repoTag) &&
        tracking.source === readTracking(existing).source &&
        currentRecord !== undefined &&
        imageTag(currentRecord).value === imageTag(record).value;
    if (!unchanged) {
        throw new Error("Gallery image ownership changed during sync");
    }
    return current;
}

/**
 * Replaces a recorded upload with the changed local image.
 *
 * The page and the gallery image are read again first. The replacement is
 * saved as an intent, so an interrupted run finishes it next time.
 * @param {ImageContext} context
 * @param {Upload} upload
 * @param {LocalImage} local
 * @returns {Promise<Upload>}
 */
async function replaceUpload(context, { record }, local) {
    const { client, pageId, existing } = context;
    const current = await reloadOwnedPage(context, record);
    const previous = await client.request(
        "GET",
        `${ENDPOINTS.image}/${record.id}`,
    );
    if (!isRecordedUpload(previous, record, pageId)) {
        throw new Error("Gallery image changed during sync");
    }

    existing.tags = current.tags;
    if (!isPendingReplacement(pendingImages(current.tags), record.id)) {
        await persistIntent(context, { replacementId: record.id });
    }

    const updated = { ...record, hash: local.hash };
    const image = await sendImage(context, local, updated, previous);
    return { record: updated, image };
}

/**
 * Uploads a local image as new, resuming a pending intent for the same
 * content when there is one.
 * @param {ImageContext} context
 * @param {LocalImage} local
 * @returns {Promise<Upload>}
 */
async function uploadNew(context, local) {
    let intent = context.pending.find(
        ({ key, hash }) => key === local.key && hash === local.hash,
    );
    if (!intent) {
        intent = newImageIntent(local);
        await persistIntent(context, intent);
    }

    const image = await sendImage(context, local, intent);
    return { record: { ...intent, id: image.id }, image };
}

/**
 * Returns the upload for a local image, uploading or replacing as needed.
 *
 * An unchanged upload is reused. A single recorded upload of the same file is
 * replaced in place. Anything else is uploaded as new.
 * @param {ImageContext} context
 * @param {LocalImage} local
 * @returns {Promise<Upload>}
 */
async function uploadFor(context, local) {
    const { uploads, recorded, pending } = context;
    const sameFile = [...uploads.values()].filter(
        ({ record }) => record.key === local.key,
    );
    const unchanged = sameFile.find(
        ({ record }) =>
            record.hash === local.hash &&
            !isPendingReplacement(pending, record.id),
    );
    if (unchanged) {
        return unchanged;
    }

    if (sameFile.length === 1 && recorded.has(sameFile[0].record.id)) {
        return replaceUpload(context, sameFile[0], local);
    }
    return uploadNew(context, local);
}

/**
 * Links every local image to its upload and rewrites the Markdown. Each file
 * is uploaded once per page, however often the page links it.
 * @param {ImageContext} context
 * @param {string} markdown
 * @param {Awaited<ReturnType<typeof localImages>>} references
 * @returns {Promise<{markdown: string, used: Set<number>}>}
 */
async function bindImages(context, markdown, references) {
    const urls = new Map();
    const used = new Set();
    for (const { image: local } of references) {
        if (urls.has(local.key)) {
            continue;
        }

        const upload = await uploadFor(context, local);
        if (Number.isSafeInteger(upload.image.id)) {
            context.uploads.set(upload.image.id, upload);
            used.add(upload.image.id);
        }
        urls.set(local.key, upload.image.url);
    }

    const links = references.map(({ image, ...link }) => ({
        ...link,
        url: urls.get(image.key),
    }));
    return { markdown: rewriteDestinations(markdown, links), used };
}

/**
 * Builds the ledger tags of the page. A replacement intent stays as long as
 * its image is not in use again.
 * @param {ImageContext} context
 * @param {Set<number>} used
 */
function ledgerTags({ uploads, pending }, used) {
    const unfinished = pending.filter(
        ({ replacementId }) =>
            uploads.has(replacementId) && !used.has(replacementId),
    );
    return [
        ...[...uploads.values()].map(({ record }) => imageTag(record)),
        ...unfinished.map(pendingImageTag),
    ];
}

/**
 * Returns the records of the uploads that the synced Markdown no longer
 * links to.
 */
function unusedUploads(uploads, used, markdown) {
    return [...uploads.values()]
        .filter(
            ({ record, image }) =>
                !used.has(record.id) && !markdown.includes(image.url),
        )
        .map(({ record }) => record);
}

/**
 * Writes a new or adopted page before its images are uploaded, because
 * uploads must belong to a page this repository tracks. Returns the lookup
 * result for the page as it is now.
 */
async function writePageFirst(options, match) {
    const { id } = await syncPage({ ...options, match });
    const existing = options.inventory.pages.find((entry) => entry.id === id);
    return { existing, adopted: false };
}

function statusOf(match, result) {
    if (match.existing === undefined) {
        return STATUS.created;
    }
    return match.adopted ? STATUS.adopted : result.status;
}

/**
 * Syncs a page and uploads the local images it links to.
 *
 * The page links to the uploads, and `sync-asset` tags record them. A page
 * without local images and without recorded uploads is synced as usual.
 * @param {object} options The options of syncPage, plus the ones below.
 * @param {string} options.file Absolute path of the Markdown file.
 * @param {string} options.workspace Real path of the workspace.
 * @param {boolean} options.dryRun
 * @returns {Promise<{status: string, id: number|string, markdown?: string, unusedImages?: ImageRecord[]}>}
 *   The sync result, the synced Markdown and the records of the uploads that
 *   the page no longer uses.
 */
export async function syncPageWithImages(options) {
    const { client, page, file, workspace, repoTag } = options;
    const references = await localImages(page.markdown, file, workspace);
    const match = await findPage(options);
    const { recorded, pending } = ownLedger(match.existing, repoTag);
    if (references.length === 0 && recorded.size === 0 && !pending.length) {
        return syncPage({ ...options, match });
    }

    const needsPageFirst =
        match.existing === undefined ||
        (match.adopted && references.length > 0);
    const current = needsPageFirst
        ? await writePageFirst(options, match)
        : match;
    const pageId = current.existing.id;
    const context = {
        ...options,
        pageId,
        existing: current.existing,
        recorded,
        pending,
        uploads: await loadUploads(client, pageId, recorded, pending),
    };

    const { markdown, used } = await bindImages(
        context,
        page.markdown,
        references,
    );
    const result = await syncPage({
        ...options,
        page: { ...page, markdown },
        match: current,
        assetTags: ledgerTags(context, used),
    });
    return {
        ...result,
        status: statusOf(match, result),
        unusedImages: unusedUploads(context.uploads, used, markdown),
        markdown,
    };
}
