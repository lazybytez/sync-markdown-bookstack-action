import { createChapter } from "./chapters.js";
import { findExisting } from "./matching.js";
import { trackedTags } from "./tracking.js";

// BookStack rejects a page without content.
const EMPTY_PAGE = "<!-- Empty page -->";

function tagsMatch(actual, expected) {
    const key = ({ name, value }) => JSON.stringify([name, value ?? ""]);
    return (
        JSON.stringify((actual ?? []).map(key).sort()) ===
        JSON.stringify(expected.map(key).sort())
    );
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
        (kind === "chapter" || (existing.chapter_id ?? null) === chapterId) &&
        tagsMatch(existing.tags, tags)
    );
}

/**
 * Sends the create or update through `perform` and records the result in the
 * inventory, so later items in the same run see it.
 */
async function writeEntry({
    client,
    entries,
    kind,
    endpoint,
    item,
    create,
    perform,
    existing,
    status,
    body,
    chapterId,
}) {
    const operation = {
        status,
        kind,
        source: item.source,
        name: item.name,
        id: existing?.id,
    };
    const result = await perform(operation, () =>
        existing
            ? client.request("PUT", `${endpoint}/${existing.id}`, { body })
            : create(body),
    );
    const id = existing?.id ?? result?.id;
    if (id === undefined) {
        throw new Error(
            `BookStack did not return an ID for ${kind} "${item.name}"`,
        );
    }
    const updated = {
        id,
        name: item.name,
        tags: body.tags,
        chapter_id: chapterId,
    };
    if (existing) {
        Object.assign(existing, updated);
    } else {
        entries.push(updated);
    }
    return id;
}

async function syncEntry(options) {
    const {
        kind,
        item,
        content,
        placement,
        repoTag,
        perform = writeImmediately,
        warn = () => {},
        match,
    } = options;
    const tags = trackedTags(item, content, repoTag);
    const { existing, adopted } =
        match ?? (await findExisting({ ...options, warn }));
    const chapterId = placement.chapter_id ?? null;
    if (isUnchanged({ existing, kind, chapterId, tags })) {
        return { status: "skipped", id: existing.id };
    }
    const status = adopted ? "adopted" : existing ? "updated" : "created";
    const id = await writeEntry({
        ...options,
        perform,
        existing,
        status,
        body: { ...content, ...placement, tags },
        chapterId,
    });
    return { status, id };
}

/**
 * Creates, updates, adopts or skips the page of a Markdown file. The page is
 * placed in `chapterId`, or at the book level when it is `null`.
 * @param {object} options
 * @param {{bookId: number, pages: object[]}} options.inventory From loadBookInventory.
 * @param {{source: string, id?: string, name: string, markdown: string, priority: number, tags: object[]}} options.page
 * @param {number|null} [options.chapterId]
 * @param {{request: Function}} options.client
 * @param {string|false} options.repoTag
 * @param {(operation: object, write: () => Promise<object>) => Promise<object>} [options.perform] Wraps each write, for example for dry runs.
 * @param {(message: string) => void} [options.warn]
 * @param {Awaited<ReturnType<typeof import("./matching.js").findPage>>} [options.match] The result of findPage, when it ran before the images were uploaded.
 * @param {{name: string, value: string}[]} [options.assetTags] The `sync-asset` tags of the uploaded images.
 * @returns {Promise<{status: "created"|"updated"|"adopted"|"skipped", id: number|string}>}
 */
export async function syncPage({
    inventory,
    page,
    chapterId,
    assetTags,
    ...options
}) {
    const { name, markdown, priority, tags } = page;
    return syncEntry({
        ...options,
        entries: inventory.pages,
        kind: "page",
        endpoint: "/pages",
        item: { ...page, assetTags },
        content: { name, markdown: markdown || EMPTY_PAGE, priority, tags },
        placement:
            chapterId == null
                ? { book_id: inventory.bookId }
                : { chapter_id: chapterId },
        create: (body) => options.client.request("POST", "/pages", { body }),
    });
}

/**
 * Creates, updates, adopts or skips the chapter of a directory in the book.
 * @param {object} options
 * @param {{bookId: number, chapters: object[]}} options.inventory From loadBookInventory.
 * @param {{source: string, name: string, description: string, priority: number, tags: object[]}} options.chapter
 * @param {{request: Function}} options.client
 * @param {string|false} options.repoTag
 * @param {(operation: object, write: () => Promise<object>) => Promise<object>} [options.perform] Wraps each write, for example for dry runs.
 * @param {(message: string) => void} [options.warn]
 * @returns {Promise<{status: "created"|"updated"|"adopted"|"skipped", id: number|string}>}
 */
export async function syncChapter({ inventory, chapter, ...options }) {
    const { name, description, priority, tags } = chapter;
    return syncEntry({
        ...options,
        entries: inventory.chapters,
        kind: "chapter",
        endpoint: "/chapters",
        item: chapter,
        content: { name, description, priority, tags },
        placement: {},
        create: (body) => createChapter(options.client, inventory.bookId, body),
    });
}
