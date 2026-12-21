import { isPagedResponse } from "../bookstack/client.js";
import { ENDPOINTS, KIND } from "./operations.js";
import { TRACKING_TAGS } from "./tracking.js";

const SEARCH_PAGE_SIZE = 100;

/**
 * Fetches every page and chapter with a source tag across all books.
 * @param {{request: Function}} client
 * @returns {Promise<object[]>} Search results with `type`, `book_id` and `tags`.
 */
export async function findTrackedContent(client) {
    const query = `[${TRACKING_TAGS.source}]`;
    const items = [];
    let result;
    let page = 0;
    do {
        page++;
        result = await client.request("GET", "/search", {
            query: { query, count: SEARCH_PAGE_SIZE, page },
        });
        if (!isPagedResponse(result)) {
            throw new Error("Invalid BookStack tracking search response");
        }
        items.push(...result.data);
    } while (result.data.length > 0 && items.length < result.total);
    return items;
}

/**
 * Returns a function that adds the tags from the tracking search to a page
 * or chapter of one book.
 */
function createTagLookup(tracked, bookId) {
    const keyOf = (kind, id) => `${kind}:${id}`;
    const tagsByKey = new Map(
        tracked
            .filter((item) => item.book_id === bookId)
            .map((item) => [keyOf(item.type, item.id), item.tags]),
    );

    return (entity, kind) => {
        const tags = tagsByKey.get(keyOf(kind, entity.id));
        return tags === undefined ? entity : { ...entity, tags };
    };
}

/**
 * Lists the pages and chapters of one book.
 *
 * Book contents do not include tags, so the tags of tracked items are taken
 * from the search results. Every page gets a `chapter_id`, which is `null` at
 * the book level.
 * @param {{request: Function}} client
 * @param {number} bookId
 * @param {object[]} tracked Results of findTrackedContent.
 * @returns {Promise<{bookId: number, slug: string, pages: object[], chapters: object[]}>}
 */
export async function loadBookInventory(client, bookId, tracked) {
    const book = await client.request("GET", `${ENDPOINTS.book}/${bookId}`);
    if (!Array.isArray(book?.contents)) {
        throw new Error(`Invalid BookStack contents for book ${bookId}`);
    }

    const withTags = createTagLookup(tracked, bookId);
    const inventory = { bookId, slug: book.slug, pages: [], chapters: [] };

    function addPage(page, chapterId) {
        const entry = { ...page, chapter_id: chapterId };
        inventory.pages.push(withTags(entry, KIND.page));
    }

    function addChapter(chapter) {
        if (!Array.isArray(chapter.pages)) {
            throw new Error(
                `Invalid BookStack contents for chapter ${chapter.id}`,
            );
        }
        inventory.chapters.push(withTags(chapter, KIND.chapter));
        for (const page of chapter.pages) {
            addPage(page, chapter.id);
        }
    }

    for (const item of book.contents) {
        if (item.type === KIND.page) {
            addPage(item, null);
        } else if (item.type === KIND.chapter) {
            addChapter(item);
        }
    }
    return inventory;
}
