import { IMAGE_TYPES, sha256 } from "./asset-formats.js";
import { ENDPOINTS, KIND } from "./operations.js";

/**
 * Gallery type of the images the sync uploads.
 */
export const GALLERY_TYPE = "gallery";

const LINKABLE_PROTOCOLS = Object.freeze(["http:", "https:"]);
const DEFAULT_MEDIA_TYPE = "application/octet-stream";

/**
 * @typedef {object} AssetType How one kind of upload is named, sent, matched
 *   and linked. `IMAGE` and `ATTACHMENT` implement it.
 * @property {string} kind `KIND.image` or `KIND.attachment`.
 * @property {(record: object, local?: object) => string} nameOf The name of
 *   the upload in BookStack.
 * @property {(local: object, record: object, pageId: number, previous?: object) => FormData} form
 *   The request body that uploads a file or replaces `previous`.
 * @property {(item: object, record: object, pageId: number) => boolean} matches
 *   Whether an item from BookStack is the upload a record describes.
 * @property {(item: object) => boolean} isUsable Whether the page can link
 *   to the item.
 * @property {(item: object, baseUrl: string) => string} urlOf The URL the
 *   page links to.
 * @property {(item: object, baseUrl: string) => string[]} urlsOf Every URL
 *   that can show the item on a page, which cleanup checks before deleting.
 * @property {(client: object, id: number) => Promise<object|undefined>} read
 *   Reads one upload again.
 * @property {(client: object, items: object[], intent: object, pageId: number) => Promise<object|undefined>} findPending
 *   Finds the upload an interrupted run made for an intent.
 */

/**
 * Checks whether an image has an HTTP(S) URL without credentials, which
 * Markdown can link to.
 * @param {object} image
 */
export function hasLinkableUrl(image) {
    const url = URL.parse(image?.url ?? "");
    return (
        url !== null &&
        LINKABLE_PROTOCOLS.includes(url.protocol) &&
        !url.username &&
        !url.password
    );
}

function fileBlob(local) {
    return new Blob([local.bytes], {
        type: IMAGE_TYPES[local.extension] ?? DEFAULT_MEDIA_TYPE,
    });
}

/**
 * Returns the only pending upload among the candidates, or fails when there
 * is more than one or it cannot be linked.
 */
function singlePending(kind, matches, isUsable) {
    if (matches.length > 1 || (matches[0] && !isUsable(matches[0]))) {
        throw new Error(
            `BookStack returned an ambiguous upload for a pending ${kind}`,
        );
    }
    return matches[0];
}

/**
 * Images go to the gallery of their page. Their name holds the nonce of the
 * upload, so an interrupted upload can be found by its name.
 * @type {AssetType}
 */
const IMAGE = Object.freeze({
    kind: KIND.image,

    nameOf({ extension, nonce }) {
        return `sync-${nonce}.${extension}`;
    },

    form(local, record, pageId, previous) {
        const name = IMAGE.nameOf(record);
        const body = new FormData();
        body.set("name", name);
        if (previous) {
            body.set("_method", "PUT");
        } else {
            body.set("type", GALLERY_TYPE);
            body.set("uploaded_to", String(pageId));
        }
        body.set("image", fileBlob(local), name);
        return body;
    },

    matches(item, record, pageId) {
        return (
            item?.id === record.id &&
            item.uploaded_to === pageId &&
            item.type === GALLERY_TYPE &&
            item.name === IMAGE.nameOf(record)
        );
    },

    isUsable: hasLinkableUrl,

    urlOf(item) {
        return item.url;
    },

    urlsOf(item) {
        return [item?.url, ...Object.values(item?.thumbs ?? {})];
    },

    read(client, id) {
        return client.request("GET", `${ENDPOINTS.image}/${id}`);
    },

    async findPending(_client, items, intent, pageId) {
        const matches = items.filter(
            (item) =>
                Number.isSafeInteger(item.id) &&
                IMAGE.matches(item, { ...intent, id: item.id }, pageId),
        );
        return singlePending(KIND.image, matches, IMAGE.isUsable);
    },
});

/**
 * Attachments keep the file name, because readers see it. An interrupted
 * upload is found by its extension and its content instead, and every
 * attachment can be linked.
 * @type {AssetType}
 */
const ATTACHMENT = Object.freeze({
    kind: KIND.attachment,

    nameOf(_record, local) {
        return local.name;
    },

    form(local, _record, pageId, previous) {
        const body = new FormData();
        body.set("name", local.name);
        if (previous) {
            body.set("_method", "PUT");
        } else {
            body.set("uploaded_to", String(pageId));
        }
        body.set("file", fileBlob(local), local.name);
        return body;
    },

    matches(item, record, pageId) {
        return (
            item?.id === record.id &&
            item.uploaded_to === pageId &&
            item.external === false &&
            (item.extension ?? "").toLowerCase() === record.extension
        );
    },

    isUsable() {
        return true;
    },

    urlOf(item, baseUrl) {
        return `${baseUrl}/attachments/${item.id}`;
    },

    urlsOf(item, baseUrl) {
        return [ATTACHMENT.urlOf(item, baseUrl)];
    },

    async read(client, id) {
        const [item] = await client.list(
            `${ENDPOINTS.attachment}?filter%5Bid%5D=${id}`,
        );
        return item;
    },

    async findPending(client, items, intent, pageId) {
        const candidates = items.filter(
            (item) =>
                Number.isSafeInteger(item.id) &&
                ATTACHMENT.matches(item, { ...intent, id: item.id }, pageId),
        );
        const matches = [];
        for (const item of candidates) {
            const { content } = await client.request(
                "GET",
                `${ENDPOINTS.attachment}/${item.id}`,
            );
            if (sha256(Buffer.from(content ?? "", "base64")) === intent.hash) {
                matches.push(item);
            }
        }
        return singlePending(KIND.attachment, matches, ATTACHMENT.isUsable);
    },
});

/**
 * The upload types by kind.
 * @type {Readonly<Record<string, AssetType>>}
 */
export const ASSET_TYPES = Object.freeze({
    [KIND.image]: IMAGE,
    [KIND.attachment]: ATTACHMENT,
});

/**
 * Returns the API path that lists the uploads of one kind on a page.
 * @param {string} kind
 * @param {number} pageId
 */
export function uploadsPath(kind, pageId) {
    return `${ENDPOINTS[kind]}?filter%5Buploaded_to%5D=${pageId}`;
}
