import { imageRecords, imageTag, isRecordedUpload } from "./image-ledger.js";
import { ownsTracking, readTracking } from "./tracking.js";

/**
 * Reads a page again and returns it only if this repository still tracks it
 * for `source`.
 */
async function reloadTrackedPage(client, pageId, source, repoTag) {
    const page = await client.request("GET", `/pages/${pageId}`);
    const tracking = page && readTracking(page);
    return page?.id === pageId &&
        ownsTracking(tracking, repoTag) &&
        tracking.source === source
        ? page
        : undefined;
}

function sameRecord(records, record) {
    const current = records.get(record.id);
    return (
        current !== undefined &&
        imageTag(current).value === imageTag(record).value
    );
}

/**
 * Checks whether any of the texts links to the image or one of its
 * thumbnails.
 */
function isReferenced(image, texts) {
    const urls = [image?.url, ...Object.values(image?.thumbs ?? {})].filter(
        (url) => typeof url === "string" && url !== "",
    );
    return texts.some(
        (text) =>
            typeof text === "string" && urls.some((url) => text.includes(url)),
    );
}

/**
 * Deletes gallery uploads that a page no longer uses.
 *
 * An upload is only deleted while this repository still tracks the page, its
 * ledger still records the upload and no Markdown or HTML of the page links
 * to it. A dry run checks the planned Markdown instead.
 * @param {object} options
 * @param {{request: Function}} options.client
 * @param {number} options.pageId
 * @param {string} options.source
 * @param {object[]} options.unusedImages Records from syncPageWithImages.
 * @param {string|false} options.repoTag
 * @param {Function} options.perform
 * @param {boolean} options.dryRun
 * @param {string} options.markdown The synced Markdown of the page.
 */
export async function deleteUnusedImages({
    client,
    pageId,
    source,
    unusedImages,
    repoTag,
    perform,
    dryRun,
    markdown,
}) {
    if (!repoTag || unusedImages.length === 0) {
        return;
    }
    const page = await reloadTrackedPage(client, pageId, source, repoTag);
    const content = dryRun ? markdown : page?.markdown;
    if (!page || typeof content !== "string") {
        return;
    }
    const texts = dryRun ? [content] : [content, page.html, page.raw_html];
    const records = imageRecords(page.tags);
    for (const record of unusedImages) {
        if (!sameRecord(records, record)) {
            continue;
        }
        const image = await client.request(
            "GET",
            `/image-gallery/${record.id}`,
        );
        if (
            isRecordedUpload(image, record, pageId) &&
            !isReferenced(image, texts)
        ) {
            await perform(
                {
                    status: "deleted",
                    kind: "image",
                    source,
                    name: image.name,
                    id: image.id,
                },
                () => client.request("DELETE", `/image-gallery/${image.id}`),
            );
        }
    }
}
