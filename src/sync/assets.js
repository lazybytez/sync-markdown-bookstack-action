import { localAssets } from "./asset-files.js";
import {
    ASSET_KINDS,
    assetRecords,
    assetTag,
    newAssetIntent,
} from "./asset-ledger.js";
import { ASSET_TYPES, uploadsPath } from "./asset-types.js";
import { findPage, syncPage } from "./content-sync.js";
import { rewriteDestinations } from "./markdown-links.js";
import { ENDPOINTS, STATUS } from "./operations.js";
import { ownsTracking, readTracking } from "./tracking.js";

// A dry run uploads nothing, so planned uploads link to this placeholder.
const DRY_RUN_URL = "https://bookstack.invalid/dry-run/";

/**
 * @typedef {import("./asset-ledger.js").AssetRecord} AssetRecord
 * @typedef {import("./asset-ledger.js").AssetIntent} AssetIntent
 * @typedef {import("./asset-files.js").LocalAsset} LocalAsset
 */

/**
 * @typedef {object} Upload
 * @property {AssetRecord} record
 * @property {object} item The image from BookStack.
 * @property {string} url Where the page links to it.
 */

/**
 * @typedef {object} AssetContext
 * @property {{request: Function, list: Function}} client
 * @property {string} baseUrl Base URL of the BookStack installation, without
 *   a trailing slash.
 * @property {number} pageId
 * @property {object} existing The inventory entry of the page.
 * @property {{source: string}} page
 * @property {string|false} repoTag
 * @property {import("./content-sync.js").Perform} perform
 * @property {boolean} dryRun
 * @property {Map<string, AssetRecord>} recorded The ledger of the page when
 *   the sync started, by upload key.
 * @property {Map<string, Upload>} uploads The uploads the page has, by
 *   upload key, updated as files are uploaded or replaced.
 */

/**
 * Returns the key of an upload, which holds its kind and ID.
 * @param {string} kind
 * @param {number} id
 */
function uploadKey(kind, id) {
    return `${kind}:${id}`;
}

/**
 * Returns the upload records of a page that this repository tracks. The
 * ledger of any other page is not trusted.
 */
function ownLedger(existing, repoTag) {
    const owned = existing && ownsTracking(readTracking(existing), repoTag);
    const tags = owned ? existing.tags : [];
    const recorded = new Map();
    for (const kind of ASSET_KINDS) {
        for (const [id, record] of assetRecords(kind, tags)) {
            recorded.set(uploadKey(kind, id), record);
        }
    }
    return { recorded };
}

/**
 * Adds the recorded uploads of one kind that still exist on the page.
 * @param {AssetContext} context
 * @param {string} kind
 * @param {object[]} items The uploads of that kind on the page.
 * @param {Map<string, Upload>} uploads Collects the uploads.
 */
function addRecordedUploads(context, kind, items, uploads) {
    const { baseUrl, pageId, recorded } = context;
    const type = ASSET_TYPES[kind];
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const [key, record] of recorded) {
        const item = byId.get(record.id);
        if (
            record.kind === kind &&
            type.matches(item, record, pageId) &&
            type.isUsable(item)
        ) {
            uploads.set(key, { record, item, url: type.urlOf(item, baseUrl) });
        }
    }
}

/**
 * Loads the uploads of the page for every kind its ledger mentions.
 * @param {AssetContext} context
 * @returns {Promise<Map<string, Upload>>}
 */
async function loadUploads(context) {
    const uploads = new Map();
    const kinds = new Set(
        [...context.recorded.values()].map(({ kind }) => kind),
    );
    for (const kind of kinds) {
        const path = uploadsPath(kind, context.pageId);
        const items = await context.client.list(path);
        addRecordedUploads(context, kind, items, uploads);
    }
    return uploads;
}

/**
 * Fails unless BookStack answered an upload with the upload the record
 * describes, which the page can link to.
 */
function checkUploaded(context, local, record, item) {
    const type = ASSET_TYPES[local.kind];
    const valid =
        Number.isSafeInteger(item?.id) &&
        type.matches(item, record, context.pageId) &&
        type.isUsable(item);
    if (!valid) {
        throw new Error(
            `BookStack did not return a valid ${local.kind} for "${local.source}"`,
        );
    }
}

/**
 * Uploads a local file to the page, or replaces `previous` in place.
 *
 * A dry run sends nothing and links to `previous` or a placeholder.
 * @param {AssetContext} context
 * @param {LocalAsset} local
 * @param {AssetRecord|AssetIntent} record
 * @param {Upload} [previous] The upload to replace.
 * @returns {Promise<{item: object, url: string}>}
 */
async function sendAsset(context, local, record, previous) {
    const { client, baseUrl, pageId, perform, dryRun } = context;
    const type = ASSET_TYPES[local.kind];
    const name = type.nameOf(record, local);
    const body = type.form(local, record, pageId, previous?.item);
    const operation = {
        status: previous ? STATUS.updated : STATUS.created,
        kind: local.kind,
        source: local.source,
        name,
    };
    const endpoint = ENDPOINTS[local.kind];
    const path = previous ? `${endpoint}/${previous.item.id}` : endpoint;
    const item = await perform(operation, () =>
        client.request("POST", path, { body }),
    );
    if (dryRun) {
        return previous ?? { item: {}, url: `${DRY_RUN_URL}${name}` };
    }

    const id = previous?.item.id ?? item?.id;
    checkUploaded(context, local, { ...record, id }, item);
    return { item, url: type.urlOf(item, baseUrl) };
}

/**
 * Reads the page again and checks that this repository still tracks it for
 * the same source, with the same record of the upload.
 * @param {AssetContext} context
 * @param {AssetRecord} record
 */
async function reloadOwnedPage(context, record) {
    const { client, pageId, repoTag, existing } = context;
    const current = await client.request("GET", `${ENDPOINTS.page}/${pageId}`);
    const tracking = current ? readTracking(current) : {};
    const currentRecord = assetRecords(record.kind, current?.tags).get(
        record.id,
    );
    const unchanged =
        current?.id === pageId &&
        ownsTracking(tracking, repoTag) &&
        tracking.source === readTracking(existing).source &&
        currentRecord !== undefined &&
        assetTag(currentRecord).value === assetTag(record).value;
    if (!unchanged) {
        throw new Error(`${record.kind} ownership changed during sync`);
    }
    return current;
}

/**
 * Replaces a recorded upload with the changed local file.
 *
 * The page and the upload are read again first.
 * @param {AssetContext} context
 * @param {Upload} upload
 * @param {LocalAsset} local
 * @returns {Promise<Upload>}
 */
async function replaceUpload(context, { record }, local) {
    const { client, pageId } = context;
    const type = ASSET_TYPES[record.kind];
    await reloadOwnedPage(context, record);
    const item = await type.read(client, record.id);
    if (!type.matches(item, record, pageId) || !type.isUsable(item)) {
        throw new Error(`${record.kind} changed during sync`);
    }

    const updated = { ...record, hash: local.hash };
    const previous = { item, url: type.urlOf(item, context.baseUrl) };
    const sent = await sendAsset(context, local, updated, previous);
    return { record: updated, ...sent };
}

/**
 * Uploads a local file as new.
 * @param {AssetContext} context
 * @param {LocalAsset} local
 * @returns {Promise<Upload>}
 */
async function uploadNew(context, local) {
    const intent = newAssetIntent(local);
    const sent = await sendAsset(context, local, intent);
    return { record: { ...intent, id: sent.item.id }, ...sent };
}

/**
 * Returns the upload for a local file, uploading or replacing as needed.
 *
 * An unchanged upload is reused. A single recorded upload of the same file is
 * replaced in place. Anything else is uploaded as new.
 * @param {AssetContext} context
 * @param {LocalAsset} local
 * @returns {Promise<Upload>}
 */
async function uploadFor(context, local) {
    const { uploads, recorded } = context;
    const sameFile = [...uploads.values()].filter(
        ({ record }) => record.kind === local.kind && record.key === local.key,
    );
    const unchanged = sameFile.find(({ record }) => record.hash === local.hash);
    if (unchanged) {
        return unchanged;
    }

    const [only] = sameFile;
    if (
        sameFile.length === 1 &&
        recorded.has(uploadKey(only.record.kind, only.record.id))
    ) {
        return replaceUpload(context, only, local);
    }
    return uploadNew(context, local);
}

/**
 * Links every local file to its upload and rewrites the Markdown. Each file
 * is uploaded once per page and kind, however often the page links it.
 * @param {AssetContext} context
 * @param {string} markdown
 * @param {Awaited<ReturnType<typeof localAssets>>} references
 * @returns {Promise<string>} The new Markdown.
 */
async function bindAssets(context, markdown, references) {
    const urls = new Map();
    for (const { asset } of references) {
        const fileKey = `${asset.kind}:${asset.key}`;
        if (urls.has(fileKey)) {
            continue;
        }

        const upload = await uploadFor(context, asset);
        if (Number.isSafeInteger(upload.item.id)) {
            const key = uploadKey(asset.kind, upload.item.id);
            context.uploads.set(key, upload);
        }
        urls.set(fileKey, upload.url);
    }

    const links = references.map(({ asset, ...link }) => ({
        ...link,
        url: urls.get(`${asset.kind}:${asset.key}`),
    }));
    return rewriteDestinations(markdown, links);
}

/**
 * Builds the ledger tags of the page from its uploads.
 * @param {AssetContext} context
 */
function ledgerTags({ uploads }) {
    return [...uploads.values()].map(({ record }) => assetTag(record));
}

/**
 * Writes a new or adopted page before its files are uploaded, because
 * uploads must belong to a page this repository tracks. Returns a match like
 * findPage does, for the page as it is now.
 */
async function writePageFirst(options, match) {
    const { id } = await syncPage({ ...options, match });
    const existing = options.inventory.pages.find((entry) => entry.id === id);
    return { existing, adopted: false };
}

/**
 * Returns the status of a page whose uploads were synced, from the lookup
 * before any write and the result of the last write.
 */
function pageStatus(match, result) {
    if (match.existing === undefined) {
        return STATUS.created;
    }
    return match.adopted ? STATUS.adopted : result.status;
}

function createAssetContext(options, current, ledger) {
    return {
        ...options,
        ...ledger,
        pageId: current.existing.id,
        existing: current.existing,
    };
}

/**
 * Syncs a page and uploads the local images it links to.
 *
 * The page links to the uploads, and `sync-asset` tags record them. A page
 * without local files and without recorded uploads is synced as usual.
 * @param {object} options The options of syncPage, plus the ones below.
 * @param {string} options.file Absolute path of the Markdown file.
 * @param {string} options.workspace Real path of the workspace.
 * @param {string} options.baseUrl Base URL of the BookStack installation,
 *   without a trailing slash.
 * @param {boolean} options.dryRun
 * @returns {Promise<{status: string, id: number|string, markdown?: string}>}
 *   The sync result and the synced Markdown.
 */
export async function syncPageWithAssets(options) {
    const { page, file, workspace, repoTag } = options;
    const references = await localAssets(page.markdown, file, workspace);
    const match = await findPage(options);
    const ledger = ownLedger(match.existing, repoTag);
    if (references.length === 0 && !ledger.recorded.size) {
        return syncPage({ ...options, match });
    }

    const needsPageFirst =
        match.existing === undefined ||
        (match.adopted && references.length > 0);
    const current = needsPageFirst
        ? await writePageFirst(options, match)
        : match;
    const context = createAssetContext(options, current, ledger);
    context.uploads = await loadUploads(context);

    const markdown = await bindAssets(context, page.markdown, references);
    const result = await syncPage({
        ...options,
        page: { ...page, markdown },
        match: current,
        assetTags: ledgerTags(context),
    });
    return {
        ...result,
        status: pageStatus(match, result),
        markdown,
    };
}
