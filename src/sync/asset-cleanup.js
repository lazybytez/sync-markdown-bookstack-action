import { mentionsUrl } from "./asset-formats.js";
import { assetRecords, assetTag } from "./asset-ledger.js";
import { ASSET_TYPES } from "./asset-types.js";
import { ENDPOINTS, KIND, STATUS, unreported } from "./operations.js";
import { ASSET_TAGS, ownsTracking, readTracking } from "./tracking.js";

/**
 * Reads a page again and returns it only if this repository still tracks it
 * for `source`.
 */
async function reloadTrackedPage(client, pageId, source, repoTag) {
    const page = await client.request("GET", `${ENDPOINTS.page}/${pageId}`);
    const tracking = page ? readTracking(page) : {};
    const tracked =
        page?.id === pageId &&
        ownsTracking(tracking, repoTag) &&
        tracking.source === source;
    return tracked ? page : undefined;
}

function isStillRecorded(tags, record) {
    const current = assetRecords(record.kind, tags).get(record.id);
    return (
        current !== undefined &&
        assetTag(current).value === assetTag(record).value
    );
}

/**
 * Checks whether any of the texts links to one of the URLs of an upload.
 */
function isReferenced(urls, texts) {
    const linkable = urls.filter((url) => typeof url === "string" && url);
    return texts.some(
        (text) =>
            typeof text === "string" &&
            linkable.some((url) => mentionsUrl(text, url)),
    );
}

/**
 * Removes the records of deleted uploads from the page tags, so the next run
 * finds the page unchanged. The write is not reported, because it only
 * follows up on the deletions.
 * @param {{client: {request: Function}, pageId: number, source: string, perform: Function}} options
 * @param {object} page The page as read before the deletions.
 * @param {import("./asset-ledger.js").AssetRecord[]} deleted
 */
async function forgetUploads(
    { client, pageId, source, perform },
    page,
    deleted,
) {
    const gone = new Set(deleted.map((record) => assetTag(record).value));
    const tags = page.tags
        .filter(
            ({ name, value }) =>
                !(name === ASSET_TAGS.record && gone.has(value)),
        )
        .map(({ name, value }) => ({ name, value }));
    const operation = {
        status: STATUS.updated,
        kind: KIND.page,
        source,
        id: pageId,
    };
    await perform(unreported(operation), () =>
        client.request("PUT", `${ENDPOINTS.page}/${pageId}`, {
            body: { tags },
        }),
    );
}

/**
 * Deletes the images and attachments that a page no longer uses.
 *
 * An upload is only deleted while this repository still tracks the page, its
 * ledger still records the upload and no Markdown or HTML of the page links
 * to it. A dry run checks the planned Markdown instead.
 * @param {object} options
 * @param {{request: Function, list: Function}} options.client
 * @param {string} options.baseUrl
 * @param {number} options.pageId
 * @param {string} options.source
 * @param {import("./asset-ledger.js").AssetRecord[]} options.unusedAssets
 *   Records from syncPageWithAssets.
 * @param {string|false} options.repoTag
 * @param {import("./content-sync.js").Perform} options.perform
 * @param {boolean} options.dryRun
 * @param {string} options.markdown The synced Markdown of the page.
 */
export async function deleteUnusedAssets(options) {
    const { client, pageId, source, unusedAssets, repoTag, dryRun } = options;
    if (!repoTag || unusedAssets.length === 0) {
        return;
    }

    const page = await reloadTrackedPage(client, pageId, source, repoTag);
    const content = dryRun ? options.markdown : page?.markdown;
    if (!page || typeof content !== "string") {
        return;
    }

    const { baseUrl } = options;
    const texts = dryRun ? [content] : [content, page.html, page.raw_html];
    const deleted = [];
    for (const record of unusedAssets) {
        if (!isStillRecorded(page.tags, record)) {
            continue;
        }

        const type = ASSET_TYPES[record.kind];
        const item = await type.read(client, record.id);
        if (
            !type.matches(item, record, pageId) ||
            isReferenced(type.urlsOf(item, baseUrl), texts)
        ) {
            continue;
        }

        const operation = {
            status: STATUS.deleted,
            kind: record.kind,
            source,
            upload: item.name,
            id: item.id,
        };
        await options.perform(operation, () =>
            client.request("DELETE", `${ENDPOINTS[record.kind]}/${item.id}`),
        );
        deleted.push(record);
    }

    if (deleted.length > 0) {
        await forgetUploads(options, page, deleted);
    }
}
