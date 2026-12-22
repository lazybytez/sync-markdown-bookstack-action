import { localAssets } from "./asset-files.js";
import { mentionsUrl } from "./asset-formats.js";
import {
    ASSET_KINDS,
    assetRecords,
    assetTag,
    pendingAssets,
    pendingAssetTag,
} from "./asset-ledger.js";
import { loadUploads, uploadFor, uploadKey } from "./asset-uploads.js";
import { findPage, syncPage } from "./content-sync.js";
import { rewriteDestinations } from "./markdown-links.js";
import { STATUS } from "./operations.js";
import { ownsTracking, readTracking } from "./tracking.js";

/**
 * @typedef {import("./asset-ledger.js").AssetRecord} AssetRecord
 * @typedef {import("./asset-uploads.js").AssetContext} AssetContext
 */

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
 * @param {{render: Function}} [options.diagrams] Renders Mermaid
 *   diagrams, when a renderer is configured.
 * @param {boolean} options.dryRun
 * @returns {Promise<{status: string, id: number|string, markdown?: string, unusedAssets?: AssetRecord[]}>}
 *   The sync result, the synced Markdown and the records of the uploads that
 *   the page no longer uses.
 */
export async function syncPageWithAssets(options) {
    const { page, file, workspace, repoTag } = options;
    const references = await localAssets(page.markdown, file, workspace, {
        attachments: options.attachments,
        diagrams: options.diagrams,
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
