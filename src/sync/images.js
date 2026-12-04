import { syncPage } from "./content-sync.js";
import { IMAGE_TYPES, localImages } from "./image-files.js";
import {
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
import { findPage } from "./matching.js";
import { ownsTracking, readTracking } from "./tracking.js";

const DRY_RUN_URL = "https://bookstack.invalid/dry-run/";

/**
 * @typedef {object} Upload
 * @property {import("./image-ledger.js").ImageRecord} record
 * @property {object} image The gallery image from BookStack.
 */

/**
 * @typedef {object} ImageContext
 * @property {{request: Function, list: Function}} client
 * @property {number} pageId
 * @property {object} existing The inventory entry of the page.
 * @property {{source: string}} page
 * @property {string|false} repoTag
 * @property {Function} perform
 * @property {boolean} dryRun
 * @property {Map<number, import("./image-ledger.js").ImageRecord>} recorded
 *   The ledger of the page when the sync started.
 * @property {import("./image-ledger.js").ImageIntent[]} pending
 * @property {Map<number, Upload>} uploads The uploads the page has, updated
 *   as images are uploaded or replaced.
 */

/**
 * Returns the upload records and pending intents of a page that this
 * repository tracks.
 */
function ownLedger(existing, repoTag) {
    const tags =
        existing && ownsTracking(readTracking(existing), repoTag)
            ? existing.tags
            : [];
    return { recorded: imageRecords(tags), pending: pendingImages(tags) };
}

function isPendingReplacement(pending, id) {
    return pending.some(({ replacementId }) => replacementId === id);
}

/**
 * Returns the uploads of a page that still exist in its gallery.
 *
 * Besides the recorded uploads, this finds uploads that an interrupted run
 * announced but never recorded. It throws if such an upload is ambiguous.
 * @param {object[]} gallery The gallery images of the page.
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
    for (const intent of pending) {
        if (intent.replacementId !== undefined) {
            continue;
        }
        const matches = gallery.filter(
            (image) =>
                Number.isSafeInteger(image.id) &&
                matchesImage(image, { ...intent, id: image.id }, pageId),
        );
        if (
            matches.length > 1 ||
            (matches.length === 1 && !hasLinkableUrl(matches[0]))
        ) {
            throw new Error(
                "BookStack returned an ambiguous gallery upload for a pending image",
            );
        }
        const [image] = matches;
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
        `/image-gallery?filter%5Buploaded_to%5D=${pageId}`,
    );
    return collectUploads(gallery, pageId, recorded, pending);
}

/**
 * Saves an intent in the page tags before any image bytes are sent.
 *
 * A dry run writes nothing.
 * @param {ImageContext} context
 * @param {import("./image-ledger.js").ImageIntent} intent
 */
async function persistIntent(context, intent) {
    const { client, existing, page, perform, dryRun } = context;
    if (dryRun) {
        return;
    }
    const tags = [...existing.tags, pendingImageTag(intent)];
    await perform(
        {
            status: "updated",
            kind: "page",
            source: page.source,
            id: existing.id,
        },
        () =>
            client.request("PUT", `/pages/${existing.id}`, { body: { tags } }),
    );
    existing.tags = tags;
}

/**
 * Uploads a local image to the page gallery, or replaces `previous` in place.
 *
 * A dry run sends nothing and returns `previous` or a placeholder.
 * @param {ImageContext} context
 * @param {import("./image-files.js").LocalImage} local
 * @param {{key: string, extension: string, nonce?: string}} record
 * @param {object} [previous] The gallery image to replace.
 */
async function sendImage(context, local, record, previous) {
    const { client, pageId, perform, dryRun } = context;
    const name = imageName(record);
    const body = new FormData();
    body.set("name", name);
    if (previous) {
        body.set("_method", "PUT");
    } else {
        body.set("type", "gallery");
        body.set("uploaded_to", String(pageId));
    }
    body.set(
        "image",
        new Blob([local.bytes], { type: IMAGE_TYPES[local.extension] }),
        name,
    );
    const image = await perform(
        {
            status: previous ? "updated" : "created",
            kind: "image",
            source: local.source,
            name,
        },
        () =>
            client.request(
                "POST",
                previous ? `/image-gallery/${previous.id}` : "/image-gallery",
                { body },
            ),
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
 * Replaces a recorded upload with the changed local image.
 *
 * The page and the gallery image are read again first. The replacement is
 * saved as an intent, so an interrupted run finishes it next time.
 * @param {ImageContext} context
 * @param {Upload} upload
 * @param {import("./image-files.js").LocalImage} local
 * @returns {Promise<Upload>}
 */
async function replaceUpload(context, { record }, local) {
    const { client, pageId, repoTag, existing } = context;
    const current = await client.request("GET", `/pages/${pageId}`);
    const tracking = current && readTracking(current);
    const currentRecord = imageRecords(current?.tags).get(record.id);
    if (
        current?.id !== pageId ||
        !ownsTracking(tracking, repoTag) ||
        tracking.source !== readTracking(existing).source ||
        !currentRecord ||
        imageTag(currentRecord).value !== imageTag(record).value
    ) {
        throw new Error("Gallery image ownership changed during sync");
    }
    const previous = await client.request("GET", `/image-gallery/${record.id}`);
    if (!isRecordedUpload(previous, record, pageId)) {
        throw new Error("Gallery image changed during sync");
    }
    existing.tags = current.tags;
    if (!isPendingReplacement(pendingImages(current.tags), record.id)) {
        await persistIntent(context, { replacementId: record.id });
    }
    const updated = { ...record, hash: local.hash };
    return {
        record: updated,
        image: await sendImage(context, local, updated, previous),
    };
}

/**
 * Returns the upload for a local image, uploading or replacing as needed.
 *
 * An unchanged upload is reused. A single recorded upload of the same file is
 * replaced in place. Anything else is uploaded as new, resuming a pending
 * intent for the same content.
 * @param {ImageContext} context
 * @param {import("./image-files.js").LocalImage} local
 * @returns {Promise<Upload|{record: object, image: {url: string}}>}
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
    let intent = pending.find(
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
 * Links every local image to its upload and rewrites the Markdown.
 *
 * Each file is handled once per page.
 * @param {ImageContext} context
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
 * Builds the `sync-asset` tags of the page.
 *
 * Replacement intents stay as long as their image is not in use again.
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
 * Returns the uploads that the synced Markdown no longer links to.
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
 * Syncs a page and uploads the local images it links to.
 *
 * The page links to the uploads, and `sync-asset` tags record them. A new or
 * adopted page is written first, because uploads must belong to a tracked
 * page.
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
    const { recorded, pending } = ownLedger(match.existing, repoTag);
    if (
        references.length === 0 &&
        recorded.size === 0 &&
        pending.length === 0
    ) {
        return syncPage({ ...options, match });
    }

    const created = match.existing === undefined;
    const { adopted } = match;
    if (created || (adopted && references.length > 0)) {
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
        existing: match.existing,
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
        match,
        assetTags: ledgerTags(context, used),
    });
    return {
        ...result,
        status: created ? "created" : adopted ? "adopted" : result.status,
        unusedImages: unusedUploads(context.uploads, used, markdown),
        markdown,
    };
}
