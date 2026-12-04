export const ASSET_TAG = "sync-asset";
const assetPattern =
    /^i1:(\d+):([a-f0-9]{64}):([a-f0-9]{64}):(jpg|jpeg|png|gif|webp|avif)$/;

/**
 * Reads the upload records from the `sync-asset` tags of a page.
 *
 * Malformed tags are ignored.
 * @param {{name: string, value: string}[]} tags
 */
export function imageRecords(tags = []) {
    const records = new Map();
    for (const { name, value } of tags) {
        const match = name === ASSET_TAG ? assetPattern.exec(value) : null;
        if (match) {
            const [, idText, key, hash, extension] = match;
            const id = Number(idText);
            if (Number.isSafeInteger(id) && id > 0) {
                records.set(id, { id, key, hash, extension });
            }
        }
    }
    return records;
}

/**
 * Builds the `sync-asset` tag that records an upload.
 * @param {{id: number, key: string, hash: string, extension: string}} record
 */
export function imageTag({ id, key, hash, extension }) {
    return { name: ASSET_TAG, value: `i1:${id}:${key}:${hash}:${extension}` };
}

/**
 * Returns the gallery name for uploads of an image source.
 * @param {{key: string, extension: string}} record
 */
export function imageName({ key, extension }) {
    return `sync-${key.slice(0, 32)}.${extension}`;
}

/**
 * Checks whether a gallery image is the upload that a record describes.
 *
 * ID, name, page and image type must all match.
 * @param {object} image
 * @param {object} record
 * @param {number} pageId
 */
export function matchesImage(image, record, pageId) {
    return (
        image?.id === record.id &&
        image.uploaded_to === pageId &&
        image.type === "gallery" &&
        image.name === imageName(record)
    );
}

function hasLinkableUrl(image) {
    const url = URL.parse(image?.url ?? "");
    return (
        url !== null &&
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password
    );
}

/**
 * Checks whether a gallery image is a recorded upload that Markdown can link
 * to.
 *
 * The URL must use HTTP(S) and carry no credentials.
 * @param {object} image A gallery image from BookStack.
 * @param {{id: number, key: string, extension: string}} record
 * @param {number} pageId
 */
export function isRecordedUpload(image, record, pageId) {
    return matchesImage(image, record, pageId) && hasLinkableUrl(image);
}
