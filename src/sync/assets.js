import { localAssets } from "./asset-files.js";
import { mentionsUrl } from "./asset-formats.js";
import {
    ASSET_KINDS,
    assetRecords,
    assetTag,
    newAssetIntent,
    pendingAssets,
    pendingAssetTag,
} from "./asset-ledger.js";
import { ASSET_TYPES, uploadsPath } from "./asset-types.js";
import { findPage, syncPage } from "./content-sync.js";
import { rewriteDestinations } from "./markdown-links.js";
import { ENDPOINTS, KIND, STATUS } from "./operations.js";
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
 * @property {object} item The image or attachment from BookStack.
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
 * @property {AssetIntent[]} pending
 * @property {Map<string, Upload>} uploads The uploads the page has, by
 *   upload key, updated as files are uploaded or replaced.
 */

/**
 * Returns the key of an upload. Images and attachments have separate IDs.
 * @param {string} kind
 * @param {number} id
 */
function uploadKey(kind, id) {
    return `${kind}:${id}`;
}

/**
 * Returns the upload records and pending intents of a page that this
 * repository tracks. The ledger of any other page is not trusted.
 */
function ownLedger(existing, repoTag) {
    const owned = existing && ownsTracking(readTracking(existing), repoTag);
    const tags = owned ? existing.tags : [];
    const recorded = new Map();
    const pending = [];
    for (const kind of ASSET_KINDS) {
        for (const [id, record] of assetRecords(kind, tags)) {
            recorded.set(uploadKey(kind, id), record);
        }
        pending.push(...pendingAssets(kind, tags));
    }
    return { recorded, pending };
}

function isPendingReplacement(pending, { kind, id }) {
    return pending.some(
        (intent) => intent.kind === kind && intent.replacementId === id,
    );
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
 * Adds the uploads of one kind that an interrupted run announced in a
 * pending intent but never recorded.
 * @param {AssetContext} context
 * @param {string} kind
 * @param {object[]} items The uploads of that kind on the page.
 * @param {Map<string, Upload>} uploads Collects the uploads.
 */
async function addRecoveredUploads(context, kind, items, uploads) {
    const { client, baseUrl, pageId, pending } = context;
    const type = ASSET_TYPES[kind];
    const newUploads = pending.filter(
        (intent) => intent.kind === kind && intent.replacementId === undefined,
    );
    for (const intent of newUploads) {
        const unrecorded = items.filter(
            (item) => !uploads.has(uploadKey(kind, item.id)),
        );
        const item = await type.findPending(client, unrecorded, intent, pageId);
        if (item) {
            const record = { ...intent, id: item.id };
            const url = type.urlOf(item, baseUrl);
            uploads.set(uploadKey(kind, item.id), { record, item, url });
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
    const kinds = new Set([
        ...[...context.recorded.values()].map(({ kind }) => kind),
        ...context.pending.map(({ kind }) => kind),
    ]);
    for (const kind of kinds) {
        const path = uploadsPath(kind, context.pageId);
        const items = await context.client.list(path);
        addRecordedUploads(context, kind, items, uploads);
        await addRecoveredUploads(context, kind, items, uploads);
    }
    return uploads;
}

/**
 * Saves an intent in the page tags before any file is sent, so an
 * interrupted run can finish it. A dry run writes nothing.
 * @param {AssetContext} context
 * @param {AssetIntent} intent
 */
async function persistIntent(context, intent) {
    const { client, existing, page, perform, dryRun } = context;
    if (dryRun) {
        return;
    }

    const tags = [...existing.tags, pendingAssetTag(intent)];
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
    const operation = {
        status: previous ? STATUS.updated : STATUS.created,
        kind: local.kind,
        source: local.source,
        name,
    };
    const endpoint = ENDPOINTS[local.kind];
    const path = previous ? `${endpoint}/${previous.item.id}` : endpoint;
    const item = await perform(operation, async () => {
        const bytes = local.bytes ?? (await local.render());
        const body = type.form(
            { ...local, bytes },
            record,
            pageId,
            previous?.item,
        );
        return client.request("POST", path, { body });
    });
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
 * The page and the upload are read again first. The replacement is saved as
 * an intent, so an interrupted run finishes it next time.
 * @param {AssetContext} context
 * @param {Upload} upload
 * @param {LocalAsset} local
 * @returns {Promise<Upload>}
 */
async function replaceUpload(context, { record }, local) {
    const { client, pageId, existing } = context;
    const type = ASSET_TYPES[record.kind];
    const current = await reloadOwnedPage(context, record);
    const item = await type.read(client, record.id);
    if (!type.matches(item, record, pageId) || !type.isUsable(item)) {
        throw new Error(`${record.kind} changed during sync`);
    }

    existing.tags = current.tags;
    const pendingNow = pendingAssets(record.kind, current.tags);
    if (!isPendingReplacement(pendingNow, record)) {
        await persistIntent(context, {
            kind: record.kind,
            replacementId: record.id,
        });
    }

    const updated = { ...record, hash: local.hash };
    const previous = { item, url: type.urlOf(item, context.baseUrl) };
    const sent = await sendAsset(context, local, updated, previous);
    return { record: updated, ...sent };
}

/**
 * Uploads a local file as new, resuming a pending intent for the same
 * content when there is one.
 * @param {AssetContext} context
 * @param {LocalAsset} local
 * @returns {Promise<Upload>}
 */
async function uploadNew(context, local) {
    let intent = context.pending.find(
        ({ kind, key, hash }) =>
            kind === local.kind && key === local.key && hash === local.hash,
    );
    if (!intent) {
        intent = newAssetIntent(local);
        await persistIntent(context, intent);
    }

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
    const { uploads, recorded, pending } = context;
    const sameFile = [...uploads.values()].filter(
        ({ record }) => record.kind === local.kind && record.key === local.key,
    );
    const unchanged = sameFile.find(
        ({ record }) =>
            record.hash === local.hash &&
            !isPendingReplacement(pending, record),
    );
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
 * @returns {Promise<{markdown: string, used: Set<string>}>} The new Markdown
 *   and the keys of the uploads it links to.
 */
async function bindAssets(context, markdown, references) {
    const urls = new Map();
    const used = new Set();
    for (const { asset } of references) {
        const fileKey = `${asset.kind}:${asset.key}`;
        if (urls.has(fileKey)) {
            continue;
        }

        const upload = await uploadFor(context, asset);
        if (Number.isSafeInteger(upload.item.id)) {
            const key = uploadKey(asset.kind, upload.item.id);
            context.uploads.set(key, upload);
            used.add(key);
        }
        urls.set(fileKey, upload.url);
    }

    const links = references.map(({ asset, ...link }) => ({
        ...link,
        url: urls.get(`${asset.kind}:${asset.key}`),
    }));
    return { markdown: rewriteDestinations(markdown, links), used };
}

/**
 * Builds the ledger tags of the page from its uploads.
 *
 * A replacement intent stays as long as its upload is not in `used`, the
 * uploads the new Markdown links to, so a later run can finish it.
 * @param {AssetContext} context
 * @param {Set<string>} used
 */
function ledgerTags({ uploads, pending }, used) {
    const unfinished = pending.filter((intent) => {
        const key = uploadKey(intent.kind, intent.replacementId);
        return (
            intent.replacementId !== undefined &&
            uploads.has(key) &&
            !used.has(key)
        );
    });
    return [
        ...[...uploads.values()].map(({ record }) => assetTag(record)),
        ...unfinished.map(pendingAssetTag),
    ];
}

/**
 * Returns the records of the uploads that are neither in `used` nor linked
 * from the synced Markdown in another way.
 */
function unusedUploads(uploads, used, markdown) {
    return [...uploads]
        .filter(
            ([key, { url }]) => !used.has(key) && !mentionsUrl(markdown, url),
        )
        .map(([, { record }]) => record);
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
 * Syncs a page and uploads the local images, attachments and diagrams it
 * links to.
 *
 * The page links to the uploads, and `sync-asset` tags record them. A page
 * without local files and without recorded uploads is synced as usual.
 * @param {object} options The options of syncPage, plus the ones below.
 * @param {string} options.file Absolute path of the Markdown file.
 * @param {string} options.workspace Real path of the workspace.
 * @param {string} options.baseUrl Base URL of the BookStack installation,
 *   without a trailing slash.
 * @param {string[]} [options.attachments] Globs of the files uploaded as
 *   attachments.
 * @param {{render: Function}} [options.kroki] Renders Mermaid diagrams,
 *   when Kroki is configured.
 * @param {boolean} options.dryRun
 * @returns {Promise<{status: string, id: number|string, markdown?: string, unusedAssets?: AssetRecord[]}>}
 *   The sync result, the synced Markdown and the records of the uploads that
 *   the page no longer uses.
 */
export async function syncPageWithAssets(options) {
    const { page, file, workspace, repoTag } = options;
    const references = await localAssets(page.markdown, file, workspace, {
        attachments: options.attachments,
        kroki: options.kroki,
        pageSource: page.source,
    });
    const match = await findPage(options);
    const ledger = ownLedger(match.existing, repoTag);
    if (
        references.length === 0 &&
        !ledger.recorded.size &&
        !ledger.pending.length
    ) {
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

    const { markdown, used } = await bindAssets(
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
        status: pageStatus(match, result),
        unusedAssets: unusedUploads(context.uploads, used, markdown),
        markdown,
    };
}
