import { TRACKING_TAGS } from "./tracking.js";

const SEARCH_PAGE_SIZE = 100;

/**
 * Fetches every page and chapter with a source tag across all books, using
 * the page/count pagination of the BookStack search endpoint.
 * @param {{request: Function}} client
 * @returns {Promise<object[]>} Search results with `type`, `book_id` and `tags`.
 */
export async function findTrackedContent(client) {
    const items = [];
    let result;
    let page = 0;
    do {
        page++;
        result = await client.request("GET", "/search", {
            query: {
                query: `[${TRACKING_TAGS.source}]`,
                count: SEARCH_PAGE_SIZE,
                page,
            },
        });
        if (
            !Array.isArray(result?.data) ||
            !Number.isSafeInteger(result.total) ||
            result.total < 0
        ) {
            throw new Error("Invalid BookStack tracking search response");
        }
        items.push(...result.data);
    } while (result.data.length > 0 && items.length < result.total);
    return items;
}

/**
 * Lists the pages and chapters of one book. Book contents do not include
 * tags, so the tags of tracked items are taken from the search results.
 * Every page gets a `chapter_id`, which is `null` at the book level.
 * @param {{request: Function}} client
 * @param {number} bookId
 * @param {object[]} tracked Results of findTrackedContent.
 * @returns {Promise<{bookId: number, pages: object[], chapters: object[]}>}
 */
export async function loadBookInventory(client, bookId, tracked) {
    const book = await client.request("GET", `/books/${bookId}`);
    if (!Array.isArray(book?.contents)) {
        throw new Error(`Invalid BookStack contents for book ${bookId}`);
    }
    const tagsByKey = new Map(
        tracked
            .filter((item) => item.book_id === bookId)
            .map((item) => [`${item.type}:${item.id}`, item.tags]),
    );

    function withTags(entity, type) {
        const tags = tagsByKey.get(`${type}:${entity.id}`);
        return tags === undefined ? entity : { ...entity, tags };
    }

    const pages = [];
    const chapters = [];
    for (const item of book.contents) {
        if (item.type === "page") {
            pages.push(withTags({ ...item, chapter_id: null }, "page"));
        }
        if (item.type === "chapter") {
            if (!Array.isArray(item.pages)) {
                throw new Error(
                    `Invalid BookStack contents for chapter ${item.id}`,
                );
            }
            chapters.push(withTags(item, "chapter"));
            for (const page of item.pages) {
                pages.push(withTags({ ...page, chapter_id: item.id }, "page"));
            }
        }
    }
    return { bookId, pages, chapters };
}
