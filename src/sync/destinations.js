import { isPagedResponse } from "../bookstack/client.js";
import { isChapterTarget } from "../config/targets.js";
import { ENDPOINTS } from "./operations.js";

/**
 * Returns the ID of the single book or chapter with a slug, among those that
 * match the extra filters.
 *
 * Only exact matches count. No match and several matches both fail, named
 * with `description`, such as `book "handbook"`.
 * @param {{request: Function}} client
 * @param {string} path `ENDPOINTS.book` or `ENDPOINTS.chapter`.
 * @param {string} slug
 * @param {{filters?: Record<string, string|number>, description: string}} options
 * @returns {Promise<number>}
 */
async function findBySlug(client, path, slug, { filters = {}, description }) {
    const query = { "filter[slug]": slug };
    for (const [field, value] of Object.entries(filters)) {
        query[`filter[${field}]`] = value;
    }

    const result = await client.request("GET", path, { query });
    if (!isPagedResponse(result)) {
        throw new Error(`Invalid BookStack response for the ${description}`);
    }
    const matches = result.data.filter(
        (item) => item.slug === slug && Number.isSafeInteger(item.id),
    );
    if (matches.length === 0) {
        throw new Error(`BookStack has no ${description}`);
    }
    if (matches.length > 1) {
        throw new Error(`BookStack has several entries for the ${description}`);
    }
    return matches[0].id;
}

async function resolveBookId(client, { bookId, bookSlug }) {
    if (bookId !== undefined) {
        return bookId;
    }
    return findBySlug(client, ENDPOINTS.book, bookSlug, {
        description: `book with the slug "${bookSlug}"`,
    });
}

/**
 * Returns the book of a chapter that is named by its ID.
 */
async function bookOfChapter(client, chapterId) {
    const chapter = await client.request(
        "GET",
        `${ENDPOINTS.chapter}/${chapterId}`,
    );
    if (!Number.isSafeInteger(chapter?.book_id)) {
        throw new Error(
            `BookStack did not return a book for chapter ${chapterId}`,
        );
    }
    return chapter.book_id;
}

async function resolveChapter(client, target) {
    if (target.chapterId !== undefined) {
        const bookId = await bookOfChapter(client, target.chapterId);
        return { bookId, chapterId: target.chapterId };
    }

    const bookId = await resolveBookId(client, target);
    const book = target.bookSlug ? `"${target.bookSlug}"` : bookId;
    const chapterId = await findBySlug(
        client,
        ENDPOINTS.chapter,
        target.chapterSlug,
        {
            filters: { book_id: bookId },
            description: `chapter with the slug "${target.chapterSlug}" in book ${book}`,
        },
    );
    return { bookId, chapterId };
}

/**
 * Resolves where a target syncs to into the IDs of its book and, for a
 * chapter target, its chapter.
 *
 * Slugs are looked up through the API, so the configuration can name books
 * and chapters as they appear in BookStack URLs.
 * @param {{request: Function}} client
 * @param {import("../config/targets.js").Target} target
 * @returns {Promise<{bookId: number, chapterId?: number}>}
 */
export async function resolveDestination(client, target) {
    if (isChapterTarget(target)) {
        return resolveChapter(client, target);
    }
    return { bookId: await resolveBookId(client, target) };
}
