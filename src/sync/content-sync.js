import { createChapter } from "./chapters.js";
import { findExisting } from "./matching.js";
import { ENDPOINTS, KIND, STATUS } from "./operations.js";
import { checkTrackingInputs, trackedTags } from "./tracking.js";

// BookStack rejects a page without content.
const EMPTY_PAGE = "<!-- Empty page -->";

/**
 * @typedef {(operation: object, write: () => Promise<object>) => Promise<object>} Perform
 * Wraps each write, for example to skip it in a dry run.
 */

function tagsMatch(actual, expected) {
    const key = ({ name, value }) => JSON.stringify([name, value ?? ""]);
    const sorted = (tags) => JSON.stringify(tags.map(key).sort());
    return sorted(actual ?? []) === sorted(expected);
}

async function writeImmediately(_operation, write) {
    return write();
}

/**
 * Checks whether an entry already has the content, which the hash in its tags
 * covers, and sits in the right chapter. An adopted entry has no tracking
 * tags yet, so it never counts as unchanged.
 */
function isUnchanged({ existing, kind, chapterId, tags }) {
    return (
        existing !== undefined &&
        (kind === KIND.chapter ||
            (existing.chapter_id ?? null) === chapterId) &&
        tagsMatch(existing.tags, tags)
    );
}

function statusOf(existing, adopted) {
    if (adopted) {
        return STATUS.adopted;
    }
    return existing ? STATUS.updated : STATUS.created;
}

/**
 * Sends the create or update through `perform` and returns the ID of the
 * entry.
 */
async function sendWrite({ client, kind, item, create, perform }, write) {
    const { existing, status, body } = write;
    const operation = {
        status,
        kind,
        source: item.source,
        name: item.name,
        id: existing?.id,
    };

    const result = await perform(operation, () =>
        existing
            ? client.request("PUT", `${ENDPOINTS[kind]}/${existing.id}`, {
                  body,
              })
            : create(body),
    );
    const id = existing?.id ?? result?.id;
    if (id === undefined) {
        throw new Error(
            `BookStack did not return an ID for ${kind} "${item.name}"`,
        );
    }
    return id;
}

/**
 * Records a written entry in the inventory, so later items in the same run
 * see it.
 */
function recordWrite(entries, existing, written) {
    if (existing) {
        Object.assign(existing, written);
    } else {
        entries.push(written);
    }
}

/**
 * Syncs one page or chapter. Unchanged entries are skipped, every other
 * entry is created, adopted or updated.
 */
async function syncEntry(options) {
    const { entries, kind, item, content, placement, repoTag } = options;
    const perform = options.perform ?? writeImmediately;
    const warn = options.warn ?? (() => {});

    const tags = trackedTags(item, content, repoTag);
    const { existing, adopted } =
        options.match ?? (await findExisting({ ...options, warn }));
    const chapterId = placement.chapter_id ?? null;
    if (isUnchanged({ existing, kind, chapterId, tags })) {
        return { status: STATUS.skipped, id: existing.id };
    }

    const status = statusOf(existing, adopted);
    const body = { ...content, ...placement, tags };
    const id = await sendWrite(
        { ...options, perform },
        { existing, status, body },
    );
    recordWrite(entries, existing, {
        id,
        name: item.name,
        tags,
        chapter_id: chapterId,
    });
    return { status, id };
}

/**
 * Finds the page that a Markdown file syncs to, without writing anything.
 *
 * Its result can be passed to syncPage as `match`, so the page is looked up
 * only once when uploads have to happen in between.
 * @param {object} options
 * @param {{request: Function}} options.client
 * @param {{pages: object[]}} options.inventory From loadBookInventory.
 * @param {{source: string, name: string, id?: string, tags: object[]}} options.page
 * @param {string|false} options.repoTag
 * @param {(message: string) => void} [options.warn]
 * @param {number} [options.adoptWithin] Chapter that an untracked page must be
 *   in to be taken over, set for a chapter target.
 * @returns {Promise<{existing?: object, adopted: boolean}>}
 */
export async function findPage(options) {
    const { client, inventory, page, repoTag, warn, adoptWithin } = options;
    checkTrackingInputs(page);
    return findExisting({
        client,
        entries: inventory.pages,
        kind: KIND.page,
        item: page,
        repoTag,
        warn: warn ?? (() => {}),
        adoptWithin,
    });
}

/**
 * Creates, updates, adopts or skips the page of a Markdown file. The page is
 * placed in `chapterId`, or at the book level when it is `null`.
 * @param {object} options
 * @param {{bookId: number, pages: object[]}} options.inventory From loadBookInventory.
 * @param {{source: string, id?: string, name: string, markdown: string, priority: number, tags: object[]}} options.page
 * @param {number|null} [options.chapterId]
 * @param {number} [options.adoptWithin] Chapter that an untracked page must be
 *   in to be taken over, set for a chapter target.
 * @param {{request: Function}} options.client
 * @param {string|false} options.repoTag
 * @param {Perform} [options.perform]
 * @param {(message: string) => void} [options.warn]
 * @param {Awaited<ReturnType<typeof findPage>>} [options.match] The result of
 *   findPage, when the page was looked up before.
 * @param {{name: string, value: string}[]} [options.assetTags] The upload
 *   records of the page.
 * @returns {Promise<{status: string, id: number|string}>} A `STATUS` other than deleted or failed.
 */
export async function syncPage({
    inventory,
    page,
    chapterId,
    assetTags,
    ...options
}) {
    const { name, markdown, priority, tags } = page;
    const placement =
        chapterId === undefined || chapterId === null
            ? { book_id: inventory.bookId }
            : { chapter_id: chapterId };

    return syncEntry({
        ...options,
        entries: inventory.pages,
        kind: KIND.page,
        item: { ...page, assetTags },
        content: { name, markdown: markdown || EMPTY_PAGE, priority, tags },
        placement,
        create: (body) =>
            options.client.request("POST", ENDPOINTS.page, { body }),
    });
}

/**
 * Creates, updates, adopts or skips the chapter of a directory in the book.
 * @param {object} options
 * @param {{bookId: number, chapters: object[]}} options.inventory From loadBookInventory.
 * @param {{source: string, name: string, description: string, priority: number, tags: object[]}} options.chapter
 * @param {{request: Function}} options.client
 * @param {string|false} options.repoTag
 * @param {Perform} [options.perform]
 * @param {(message: string) => void} [options.warn]
 * @returns {Promise<{status: string, id: number|string}>} A `STATUS` other than deleted or failed.
 */
export async function syncChapter({ inventory, chapter, ...options }) {
    const { name, description, priority, tags } = chapter;

    return syncEntry({
        ...options,
        entries: inventory.chapters,
        kind: KIND.chapter,
        item: chapter,
        content: { name, description, priority, tags },
        placement: {},
        create: (body) => createChapter(options.client, inventory.bookId, body),
    });
}
