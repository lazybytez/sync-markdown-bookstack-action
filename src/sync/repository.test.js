import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { syncRepository } from "./repository.js";

let cwd;
beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "bookstack-repository-"));
});
afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
});

async function file(path, contents) {
    const location = join(cwd, path);
    await mkdir(dirname(location), { recursive: true });
    await writeFile(location, contents);
}

/**
 * Simulates the BookStack API calls of the sync with the behaviour of the
 * real API.
 *
 * Book contents carry no tags, an update only changes the fields it sends,
 * the search pages through its results and unknown IDs fail with HTTP 404.
 * Pages render their headings with `bkmrk-` IDs, and books and chapters have
 * slugs. Images and attachments belong to a page. Routes in `failures` throw their message, and routes in `responses`
 * return the given body instead.
 * @param {{books?: number[], failures?: object, responses?: object}} [options]
 */
function fakeBookStack({ books = [12], failures = {}, responses = {} } = {}) {
    const items = [];
    const uploads = { "image-gallery": [], attachments: [] };
    let nextId = 100;
    const slug = (text) => text.toLowerCase().replaceAll(" ", "-");
    const render = (markdown = "") =>
        [...markdown.matchAll(/^(#{1,6}) (.+)$/gm)]
            .map(
                ([, marks, text]) =>
                    `<h${marks.length} id="bkmrk-${slug(text)}">${text}</h${marks.length}>`,
            )
            .join("\n");
    const withDetails = (item) =>
        item.type === "chapter"
            ? {
                  ...structuredClone(item),
                  slug: slug(item.name),
                  book_slug: `book-${item.book_id}`,
                  pages: pagesIn(item.book_id, item.id),
              }
            : { ...structuredClone(item), html: render(item.markdown) };
    const notFound = (route) =>
        new Error(`${route} failed (HTTP 404): Not found`);
    const find = (type, id) =>
        items.find((item) => item.type === type && item.id === id);
    const pagesIn = (bookId, chapterId) =>
        items
            .filter(
                (item) =>
                    item.type === "page" &&
                    item.book_id === bookId &&
                    item.chapter_id === chapterId,
            )
            .map(({ id, name, book_id, chapter_id }) => ({
                id,
                name,
                book_id,
                chapter_id,
            }));

    function search({ query, count, page }) {
        expect(query).toBe("[sync-source]");
        const matches = items
            .filter(({ tags }) =>
                tags.some(({ name }) => name === "sync-source"),
            )
            .map(({ id, type, name, book_id, tags }) => ({
                id,
                type,
                name,
                book_id,
                tags,
            }));
        const start = (page - 1) * count;
        return {
            data: matches.slice(start, start + count),
            total: matches.length,
        };
    }

    /**
     * Lists books or chapters filtered by slug, and chapters also by book.
     * Book slugs are `book-<id>`, chapter slugs come from their name.
     */
    function listBySlug(path, query) {
        const slug = query["filter[slug]"];
        const entries =
            path === "/books"
                ? books.map((id) => ({ id, slug: `book-${id}` }))
                : items
                      .filter(({ type }) => type === "chapter")
                      .map(({ id, name, book_id }) => ({
                          id,
                          book_id,
                          slug: name.toLowerCase().replaceAll(" ", "-"),
                      }));
        const bookId = query["filter[book_id]"];
        const data = entries.filter(
            (entry) =>
                entry.slug === slug &&
                (bookId === undefined || entry.book_id === Number(bookId)),
        );
        return { data, total: data.length };
    }

    function bookContents(bookId) {
        const chapters = items
            .filter(
                ({ type, book_id }) => type === "chapter" && book_id === bookId,
            )
            .map(({ id, name, book_id }) => ({
                id,
                name,
                book_id,
                type: "chapter",
                pages: pagesIn(bookId, id),
            }));
        const pages = pagesIn(bookId, null).map((page) => ({
            ...page,
            type: "page",
        }));
        return {
            id: bookId,
            slug: `book-${bookId}`,
            contents: [...pages, ...chapters],
        };
    }

    function create(type, body, route) {
        const chapter = body.chapter_id && find("chapter", body.chapter_id);
        const bookId = chapter ? chapter.book_id : body.book_id;
        if (!books.includes(bookId)) {
            throw notFound(route);
        }
        const item = {
            id: nextId++,
            type,
            name: body.name,
            book_id: bookId,
            tags: body.tags ?? [],
            ...(type === "page" && {
                chapter_id: chapter ? chapter.id : null,
                markdown: body.markdown,
            }),
        };
        items.push(item);
        return structuredClone(item);
    }

    function update(item, body) {
        for (const field of ["name", "tags", "markdown", "priority"]) {
            if (Object.hasOwn(body, field)) {
                item[field] = body[field];
            }
        }
        if (item.type === "page" && body.chapter_id !== undefined) {
            item.chapter_id = body.chapter_id;
            item.book_id = find("chapter", body.chapter_id).book_id;
        } else if (item.type === "page" && body.book_id !== undefined) {
            item.chapter_id = null;
            item.book_id = body.book_id;
        }
        return structuredClone(item);
    }

    function upload(collection, body) {
        const name = body.get("name");
        const details =
            collection === "attachments"
                ? { external: false, extension: name.split(".").at(-1) }
                : {
                      type: "gallery",
                      url: `https://bookstack.example/uploads/${name}`,
                  };
        const item = {
            id: nextId++,
            name,
            uploaded_to: Number(body.get("uploaded_to")),
            ...details,
        };
        uploads[collection].push(item);
        return item;
    }

    /** Lists uploads with a filter such as `filter[uploaded_to]=100`. */
    const list = vi.fn(async (path) => {
        const { pathname, searchParams } = new URL(path, "http://localhost");
        const [[filter, value]] = searchParams;
        const field = /^filter\[(.+)\]$/.exec(filter)[1];
        return uploads[pathname.slice(1)].filter(
            (item) => item[field] === Number(value),
        );
    });

    const request = vi.fn(async (method, path, { body, query } = {}) => {
        const route = `${method} ${path}`;
        if (failures[route]) {
            throw new Error(failures[route]);
        }
        if (Object.hasOwn(responses, route)) {
            return responses[route];
        }
        if (route === "GET /search") {
            return search(query);
        }
        if (route === "GET /books" || route === "GET /chapters") {
            return listBySlug(path, query);
        }
        const [, collection, rawId] = /^\/([a-z-]+)(?:\/(\d+))?$/.exec(path);
        const id = Number(rawId);
        if (collection === "books") {
            if (!books.includes(id)) {
                throw notFound(route);
            }
            return bookContents(id);
        }
        if (Object.hasOwn(uploads, collection)) {
            const stored = uploads[collection];
            if (method === "POST") {
                return upload(collection, body);
            }
            const index = stored.findIndex((item) => item.id === id);
            return method === "DELETE"
                ? void stored.splice(index, 1)
                : stored[index];
        }
        const type = collection === "pages" ? "page" : "chapter";
        if (method === "POST") {
            return create(type, body, route);
        }
        const item = find(type, id);
        if (!item) {
            throw notFound(route);
        }
        if (method === "GET") {
            return withDetails(item);
        }
        if (method === "PUT") {
            return update(item, body);
        }
        items.splice(items.indexOf(item), 1);
        return undefined;
    });
    return { items, uploads, failures, request, client: { request, list } };
}

function configuration(targets, attachments) {
    return {
        attachments,
        targets: targets.map(({ path, ...target }) => ({
            path: join(cwd, path),
            ...target,
        })),
        source: "config input",
        cwd,
        repoTag: "org/repo",
    };
}

function sync(bookStack, targets, { attachments, ...options } = {}) {
    return syncRepository({
        client: bookStack.client,
        configuration: configuration(targets, attachments),
        repoTag: "org/repo",
        baseUrl: "https://bookstack.example",
        deleteOrphans: false,
        dryRun: false,
        ...options,
    });
}

function statuses(reports) {
    return reports.flatMap(({ operations }) =>
        operations.map(
            ({ status, kind, source }) => `${status} ${kind} ${source}`,
        ),
    );
}

function requests(bookStack, method) {
    return bookStack.request.mock.calls
        .filter(([verb]) => verb === method)
        .map(([, path]) => path);
}

test("reports unchanged pages and chapters as skipped on the next run", async () => {
    await file("docs/intro.md", "# Intro");
    await file("docs/ops/guide.md", "# Guide");
    const bookStack = fakeBookStack();
    const targets = [{ path: "docs", bookId: 12 }];

    await sync(bookStack, targets);
    const reports = await sync(bookStack, targets);

    expect(statuses(reports)).toEqual([
        "skipped page docs/intro.md",
        "skipped chapter docs/ops",
        "skipped page docs/ops/guide.md",
    ]);
});

test("reports a missing target with its selection error and syncs the others", async () => {
    await file("docs/intro.md", "# Intro");
    const bookStack = fakeBookStack();

    const [missing, docs] = await sync(bookStack, [
        { path: "missing", bookId: 12 },
        { path: "docs", bookId: 12 },
    ]);

    expect(missing.operations).toEqual([
        {
            status: "failed",
            kind: "target",
            source: "missing",
            reason: expect.stringMatching(
                /^config input: target 1: Could not access target path ".*\/missing" \(ENOENT\)$/,
            ),
        },
    ]);
    expect(statuses([docs])).toEqual(["created page docs/intro.md"]);
});

/**
 * Runs `use` with a sync function whose configuration reaches the workspace
 * through a symlink.
 */
async function withSymlinkedCwd(use) {
    const link = `${cwd}-link`;
    await symlink(cwd, link);
    const syncLinked = (bookStack, targets, options = {}) =>
        syncRepository({
            client: bookStack.client,
            configuration: {
                targets: targets.map(({ path, ...target }) => ({
                    path: join(link, path),
                    ...target,
                })),
                source: "config input",
                cwd: link,
            },
            repoTag: "org/repo",
            baseUrl: "https://bookstack.example",
            deleteOrphans: false,
            dryRun: false,
            ...options,
        });
    try {
        await use(syncLinked);
    } finally {
        await rm(link);
    }
}

test("names targets by their configured path when the workspace is a symlink", async () => {
    await file("docs/intro.md", "# Intro");

    await withSymlinkedCwd(async (syncLinked) => {
        const [report] = await syncLinked(fakeBookStack(), [
            { path: "docs", bookId: 12 },
        ]);

        expect(report.path).toBe("docs");
        expect(statuses([report])).toEqual(["created page docs/intro.md"]);
    });
});

test("keeps the pages of a missing nested target when the workspace is a symlink", async () => {
    await file("docs/intro.md", "# Intro");
    await file("docs/archive/old.md", "# Old");
    const bookStack = fakeBookStack();
    const targets = [
        { path: "docs", bookId: 12 },
        { path: "docs/archive", bookId: 12 },
    ];

    await withSymlinkedCwd(async (syncLinked) => {
        await syncLinked(bookStack, targets);
        await rm(join(cwd, "docs", "archive"), { recursive: true });
        await syncLinked(bookStack, targets, { deleteOrphans: true });
    });

    expect(requests(bookStack, "DELETE")).toEqual([]);
});

test("reports a parse error without repeating the file name", async () => {
    await file("docs/broken.md", "---\ntitle: [\n---\n# Broken");

    const [report] = await sync(fakeBookStack(), [
        { path: "docs", bookId: 12 },
    ]);

    expect(report.operations).toEqual([
        {
            status: "failed",
            kind: "page",
            source: "docs/broken.md",
            reason: expect.stringMatching(/^invalid YAML: /),
        },
    ]);
});

test("sends no request when no target can be synced", async () => {
    const bookStack = fakeBookStack();

    await sync(bookStack, [{ path: "missing", bookId: 12 }]);
    expect(bookStack.request).not.toHaveBeenCalled();
});

test("fails each file once and writes nothing when the tracking search fails", async () => {
    await file("docs/one.md", "# One");
    await file("docs/two.md", "# Two");
    await mkdir(join(cwd, "empty"));
    const bookStack = fakeBookStack({
        failures: { "GET /search": "Search is down" },
    });

    const reports = await sync(bookStack, [
        { path: "docs", bookId: 12 },
        { path: "empty", bookId: 12 },
    ]);

    expect(statuses(reports)).toEqual([
        "failed page docs/one.md",
        "failed page docs/two.md",
        "failed target empty",
    ]);
    expect(reports[1].operations[0].reason).toBe("Search is down");
    expect(bookStack.request).toHaveBeenCalledTimes(1);
});

test.each([
    ["does not exist", {}, "GET /chapters/7 failed (HTTP 404): Not found"],
    [
        "comes back without a book",
        { responses: { "GET /chapters/7": { id: 7, name: "Ops" } } },
        "BookStack did not return a book for chapter 7",
    ],
])(
    "fails a chapter target whose chapter %s",
    async (_label, options, reason) => {
        await file("ops/guide.md", "# Guide");
        const bookStack = fakeBookStack(options);

        const [report] = await sync(bookStack, [{ path: "ops", chapterId: 7 }]);

        expect(report.operations).toEqual([
            { status: "failed", kind: "page", source: "ops/guide.md", reason },
        ]);
    },
);

test("syncs into a chapter target and finds its pages on the next run", async () => {
    await file("ops/guide.md", "# Guide");
    const bookStack = fakeBookStack();
    const chapter = await bookStack.client.request("POST", "/chapters", {
        body: { name: "Ops", book_id: 12 },
    });
    const targets = [{ path: "ops", chapterId: chapter.id }];

    await sync(bookStack, targets);
    const reports = await sync(bookStack, targets);

    expect(statuses(reports)).toEqual(["skipped page ops/guide.md"]);
    expect(bookStack.items.at(-1)).toMatchObject({
        name: "Guide",
        book_id: 12,
        chapter_id: chapter.id,
    });
});

test("pages through the tracking search", async () => {
    for (let index = 0; index < 101; index++) {
        await file(`docs/page-${index}.md`, `# Page ${index}`);
    }
    const bookStack = fakeBookStack();
    const targets = [{ path: "docs", bookId: 12 }];

    await sync(bookStack, targets);
    const reports = await sync(bookStack, targets);

    expect(
        new Set(statuses(reports).map((line) => line.split(" ")[0])),
    ).toEqual(new Set(["skipped"]));
    expect(
        requests(bookStack, "GET").filter((path) => path === "/search"),
    ).toHaveLength(3);
});

test("fails a target whose book does not exist", async () => {
    await file("docs/intro.md", "# Intro");
    const bookStack = fakeBookStack();

    const [report] = await sync(bookStack, [{ path: "docs", bookId: 99 }]);

    expect(statuses([report])).toEqual(["failed page docs/intro.md"]);
    expect(report.operations[0].reason).toBe(
        "GET /books/99 failed (HTTP 404): Not found",
    );
});

test("loads a book once for all its targets", async () => {
    await file("docs/intro.md", "# Intro");
    await file("guides/setup.md", "# Setup");
    const bookStack = fakeBookStack();

    await sync(bookStack, [
        { path: "docs", bookId: 12 },
        { path: "guides", bookId: 12 },
    ]);

    expect(
        requests(bookStack, "GET").filter((path) => path === "/books/12"),
    ).toHaveLength(1);
});

test("keeps a page whose stable ID another target of the book still uses", async () => {
    await file("docs/guide.md", "---\nid: guide\n---\n# Guide");
    const bookStack = fakeBookStack();
    const targets = [
        { path: "docs", bookId: 12 },
        { path: "guides", bookId: 12 },
    ];
    await mkdir(join(cwd, "guides"));
    await sync(bookStack, targets);
    await rm(join(cwd, "docs", "guide.md"));
    await file("guides/guide.md", "---\nid: guide\n---\n# Guide moved");
    const [page] = bookStack.items;
    bookStack.failures[`PUT /pages/${page.id}`] = "Denied";

    const reports = await sync(bookStack, targets, { deleteOrphans: true });

    expect(statuses(reports)).toEqual(["failed page guides/guide.md"]);
    expect(requests(bookStack, "DELETE")).toEqual([]);
});

test("fails the pages of a failed chapter without writing them elsewhere", async () => {
    await file("docs/ops/guide.md", "# Guide");
    const bookStack = fakeBookStack({
        failures: { "POST /chapters": "Denied" },
    });

    const [report] = await sync(bookStack, [{ path: "docs", bookId: 12 }]);

    expect(report.operations).toEqual([
        {
            status: "failed",
            kind: "chapter",
            source: "docs/ops",
            reason: "Denied",
        },
        {
            status: "failed",
            kind: "page",
            source: "docs/ops/guide.md",
            reason: 'Chapter "docs/ops" failed: Denied',
        },
    ]);
    expect(requests(bookStack, "POST")).toEqual(["/chapters"]);
});

test("adopts only pages of its own chapter for a chapter target", async () => {
    await file("ops/guide.md", "# Guide");
    const bookStack = fakeBookStack();
    const target = await bookStack.client.request("POST", "/chapters", {
        body: { name: "Ops", book_id: 12 },
    });
    const other = await bookStack.client.request("POST", "/chapters", {
        body: { name: "Other", book_id: 12 },
    });
    const foreign = await bookStack.client.request("POST", "/pages", {
        body: { name: "Guide", chapter_id: other.id, markdown: "Keep" },
    });

    const [report] = await sync(bookStack, [
        { path: "ops", chapterId: target.id },
    ]);
    expect(statuses([report])).toEqual(["created page ops/guide.md"]);
    expect(bookStack.items.find(({ id }) => id === foreign.id)).toMatchObject({
        chapter_id: other.id,
        markdown: "Keep",
    });
});

test("still adopts a page of its own chapter for a chapter target", async () => {
    await file("ops/guide.md", "# Guide");
    const bookStack = fakeBookStack();
    const target = await bookStack.client.request("POST", "/chapters", {
        body: { name: "Ops", book_id: 12 },
    });
    await bookStack.client.request("POST", "/pages", {
        body: { name: "Guide", chapter_id: target.id, markdown: "Old" },
    });

    const [report] = await sync(bookStack, [
        { path: "ops", chapterId: target.id },
    ]);
    expect(statuses([report])).toEqual(["adopted page ops/guide.md"]);
});

test("adopts a version 1 page named after a heading with inline Markdown", async () => {
    await file("docs/task.md", "# Using `task` runner\n\nText");
    const bookStack = fakeBookStack();
    const v1 = await bookStack.client.request("POST", "/pages", {
        body: { name: "Using `task` runner", book_id: 12, markdown: "Old" },
    });

    const [report] = await sync(bookStack, [{ path: "docs", bookId: 12 }]);
    expect(statuses([report])).toEqual(["adopted page docs/task.md"]);
    expect(bookStack.items).toEqual([
        expect.objectContaining({ id: v1.id, name: "Using task runner" }),
    ]);
});

test("keeps the page of a moved file when the target it moved to failed", async () => {
    await file("docs/a.md", "---\nid: a\n---\n# A");
    const bookStack = fakeBookStack();
    const targets = [
        { path: "docs", bookId: 12 },
        { path: "docs/sub", bookId: 12 },
    ];
    await sync(bookStack, targets);
    await rm(join(cwd, "docs", "a.md"));
    await file("docs/sub/a.md", "---\nid: a\npriority: 1.5\n---\n# A");

    const [docs] = await sync(bookStack, targets, { deleteOrphans: true });
    expect(requests(bookStack, "DELETE")).toEqual([]);
    expect(docs.warnings).toEqual([
        "Skipping orphan cleanup because another target of this book failed",
    ]);
});

test("skips cleanup when a chapter target fails before its book is known", async () => {
    await file("docs/gone.md", "# Gone");
    await file("ops/a.md", "# A");
    const bookStack = fakeBookStack();
    await sync(bookStack, [{ path: "docs", bookId: 12 }]);
    await rm(join(cwd, "docs", "gone.md"));
    await file("docs/kept.md", "# Kept");

    const [docs] = await sync(
        bookStack,
        [
            { path: "docs", bookId: 12 },
            { path: "ops", chapterId: 999 },
        ],
        { deleteOrphans: true },
    );
    expect(requests(bookStack, "DELETE")).toEqual([]);
    expect(docs.warnings).toEqual([
        "Skipping orphan cleanup because another target of this book failed",
    ]);
});

test("syncs into a book named by its slug", async () => {
    await file("docs/intro.md", "# Intro");
    const bookStack = fakeBookStack();

    const [report] = await sync(bookStack, [
        { path: "docs", bookSlug: "book-12" },
    ]);
    expect(statuses([report])).toEqual(["created page docs/intro.md"]);
    expect(report).toMatchObject({ bookId: 12 });
    expect(bookStack.items).toEqual([
        expect.objectContaining({ name: "Intro", book_id: 12 }),
    ]);
});

test("syncs into a chapter named by its slug within the right book", async () => {
    await file("ops/guide.md", "# Guide");
    const bookStack = fakeBookStack({ books: [12, 13] });
    await bookStack.client.request("POST", "/chapters", {
        body: { name: "Ops", book_id: 12 },
    });
    const target = await bookStack.client.request("POST", "/chapters", {
        body: { name: "Ops", book_id: 13 },
    });

    const [report] = await sync(bookStack, [
        { path: "ops", bookSlug: "book-13", chapterSlug: "ops" },
    ]);
    expect(report).toMatchObject({ bookId: 13, chapterId: target.id });
    expect(bookStack.items.at(-1)).toMatchObject({
        name: "Guide",
        book_id: 13,
        chapter_id: target.id,
    });

    const [again] = await sync(bookStack, [
        { path: "ops", bookSlug: "book-13", chapterSlug: "ops" },
    ]);
    expect(statuses([again])).toEqual(["skipped page ops/guide.md"]);
});

test.each([
    [
        "book",
        { bookSlug: "missing" },
        'BookStack has no book with the slug "missing"',
    ],
    [
        "chapter",
        { bookSlug: "book-12", chapterSlug: "missing" },
        'BookStack has no chapter with the slug "missing" in book "book-12"',
    ],
])(
    "fails only the target of an unknown %s slug",
    async (_kind, destination, reason) => {
        await file("docs/intro.md", "# Intro");
        await file("other/note.md", "# Note");
        const bookStack = fakeBookStack();

        const [failed, other] = await sync(bookStack, [
            { path: "docs", ...destination },
            { path: "other", bookId: 12 },
        ]);
        expect(failed.operations).toEqual([
            expect.objectContaining({
                status: "failed",
                source: "docs/intro.md",
                reason,
            }),
        ]);
        expect(statuses([other])).toEqual(["created page other/note.md"]);
    },
);

const location = {
    serverUrl: "https://github.com",
    repository: "org/repo",
    ref: "main",
};

async function linkedDocs() {
    await file(
        "docs/intro.md",
        [
            "# Intro",
            "## Local",
            "[page](ops/guide.md) [heading](ops/guide.md#deploy-now)",
            "[chapter](ops/) [book](./) [source](../src/app.js)",
            "[missing](missing.md) [web](https://example.com) [own](#local)",
        ].join("\n\n"),
    );
    await file("docs/ops/guide.md", "# Guide\n\n## Deploy now\n\nText");
    await file("src/app.js", "export {};");
}

function markdownOf(bookStack, name) {
    return bookStack.items.find((item) => item.name === name).markdown;
}

test("turns relative links into links to pages, chapters, books and GitHub", async () => {
    await linkedDocs();
    const bookStack = fakeBookStack();

    const [report] = await sync(bookStack, [{ path: "docs", bookId: 12 }], {
        location,
    });
    expect(markdownOf(bookStack, "Intro")).toBe(
        [
            "## Local",
            "[page](https://bookstack.example/link/102) [heading](https://bookstack.example/link/102#bkmrk-deploy-now)",
            "[chapter](https://bookstack.example/books/book-12/chapter/ops) [book](https://bookstack.example/books/book-12) [source](https://github.com/org/repo/blob/main/src/app.js)",
            "[missing](missing.md) [web](https://example.com) [own](#bkmrk-local)",
        ].join("\n\n"),
    );
    expect(statuses([report])).toEqual([
        "created page docs/intro.md",
        "created chapter docs/ops",
        "created page docs/ops/guide.md",
    ]);
    expect(report.warnings).toEqual([
        'docs/intro.md: link "missing.md" points to no file in the repository',
    ]);
});

test("keeps linked pages unchanged on the next run", async () => {
    await linkedDocs();
    const bookStack = fakeBookStack();
    const targets = [{ path: "docs", bookId: 12 }];
    await sync(bookStack, targets, { location });
    bookStack.request.mockClear();

    const reports = await sync(bookStack, targets, { location });
    expect(statuses(reports)).toEqual([
        "skipped page docs/intro.md",
        "skipped chapter docs/ops",
        "skipped page docs/ops/guide.md",
    ]);
    expect(requests(bookStack, "PUT")).toEqual([]);
});

test("updates a link when the linked heading is renamed", async () => {
    await linkedDocs();
    const bookStack = fakeBookStack();
    const targets = [{ path: "docs", bookId: 12 }];
    await sync(bookStack, targets, { location });
    await file("docs/ops/guide.md", "# Guide\n\n## Deploy later\n\nText");
    await file(
        "docs/intro.md",
        "# Intro\n\n[heading](ops/guide.md#deploy-later)",
    );

    const reports = await sync(bookStack, targets, { location });
    expect(markdownOf(bookStack, "Intro")).toBe(
        "[heading](https://bookstack.example/link/102#bkmrk-deploy-later)",
    );
    expect(statuses(reports)).toEqual([
        "updated page docs/intro.md",
        "skipped chapter docs/ops",
        "updated page docs/ops/guide.md",
    ]);
    expect(reports[0].warnings).toEqual([]);
});

test("warns about a link to a heading the linked file does not have", async () => {
    await file("docs/intro.md", "# Intro\n\n[heading](guide.md#nothing)");
    await file("docs/guide.md", "# Guide\n\n## Deploy");
    const bookStack = fakeBookStack();

    const [report] = await sync(bookStack, [{ path: "docs", bookId: 12 }]);
    expect(markdownOf(bookStack, "Intro")).toBe(
        "[heading](https://bookstack.example/link/100)",
    );
    expect(report.warnings).toEqual([
        'docs/intro.md: link to "docs/guide.md#nothing" does not match a heading, so it opens the page',
    ]);
});

test("keeps links to files that are not synced without a GitHub location", async () => {
    await file("docs/intro.md", "# Intro\n\n[source](../src/app.js)");
    await file("src/app.js", "export {};");
    const bookStack = fakeBookStack();

    await sync(bookStack, [{ path: "docs", bookId: 12 }]);
    expect(markdownOf(bookStack, "Intro")).toBe("[source](../src/app.js)");
});

test("reports a page as updated when only its second sync changes it", async () => {
    await file("docs/intro.md", "# Intro\n\n[new](ops/new.md)");
    await file("docs/ops/old.md", "# Old");
    const bookStack = fakeBookStack();
    const targets = [{ path: "docs", bookId: 12 }];
    await sync(bookStack, targets);
    await file("docs/ops/new.md", "# New");

    const reports = await sync(bookStack, targets);
    expect(markdownOf(bookStack, "Intro")).toBe(
        "[new](https://bookstack.example/link/103)",
    );
    expect(statuses(reports)).toContain("updated page docs/intro.md");
});

test("links a chapter on GitHub when BookStack does not return its slugs", async () => {
    await linkedDocs();
    const bookStack = fakeBookStack();
    const targets = [{ path: "docs", bookId: 12 }];
    await sync(bookStack, targets, { location });
    bookStack.failures["GET /chapters/101"] = "GET /chapters/101 failed";

    const reports = await sync(bookStack, targets, { location });
    expect(markdownOf(bookStack, "Intro")).toContain(
        "[chapter](https://github.com/org/repo/tree/main/docs/ops)",
    );
    expect(statuses(reports)).not.toContainEqual(
        expect.stringMatching(/^failed/),
    );
});

test("links the root of a chapter target to its chapter", async () => {
    await file("ops/guide.md", "# Guide\n\n[all of ops](./)");
    const bookStack = fakeBookStack();
    const chapter = await bookStack.client.request("POST", "/chapters", {
        body: { name: "Ops", book_id: 12 },
    });

    await sync(bookStack, [{ path: "ops", chapterId: chapter.id }]);
    expect(markdownOf(bookStack, "Guide")).toBe(
        "[all of ops](https://bookstack.example/books/book-12/chapter/ops)",
    );
});

const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XzWQAAAAASUVORK5CYII=",
    "base64",
);

test("uploads the files of a page once, although its links are only known later", async () => {
    await file("docs/setup.png", PNG);
    await file("docs/spec.txt", "Specification");
    await file(
        "docs/intro.md",
        "# Intro\n\n![Setup](setup.png) [spec](spec.txt) [new](ops/new.md)",
    );
    await file("docs/ops/new.md", "# New");
    const bookStack = fakeBookStack();
    const targets = [{ path: "docs", bookId: 12 }];
    const options = { attachments: ["**/*.txt"] };

    const reports = await sync(bookStack, targets, options);
    const { "image-gallery": images, attachments } = bookStack.uploads;
    expect(images).toHaveLength(1);
    expect(attachments).toHaveLength(1);
    expect(markdownOf(bookStack, "Intro")).toBe(
        `![Setup](${images[0].url}) [spec](https://bookstack.example/attachments/${attachments[0].id}) [new](https://bookstack.example/link/${bookStack.items.at(-1).id})`,
    );
    expect(statuses(reports)).toEqual([
        "created image docs/setup.png",
        "created attachment docs/spec.txt",
        "created page docs/intro.md",
        "created chapter docs/ops",
        "created page docs/ops/new.md",
    ]);

    bookStack.request.mockClear();
    await sync(bookStack, targets, options);
    expect(requests(bookStack, "POST")).toEqual([]);
    expect(requests(bookStack, "PUT")).toEqual([]);
});

test("plans the upload of a page once in a dry run that links it twice", async () => {
    await file("docs/setup.png", PNG);
    await file("docs/intro.md", "# Intro\n\n![Setup](setup.png) [b](z.md)");
    await file("docs/z.md", "# Zed");
    const bookStack = fakeBookStack();
    await bookStack.client.request("POST", "/pages", {
        body: { name: "Zed", book_id: 12, markdown: "Old" },
    });

    const reports = await sync(bookStack, [{ path: "docs", bookId: 12 }], {
        dryRun: true,
    });
    expect(statuses(reports)).toEqual([
        "created image docs/setup.png",
        "created page docs/intro.md",
        "adopted page docs/z.md",
    ]);
});

test("plans the deletion of an unused upload for a moved page in a dry run", async () => {
    await file("docs/setup.png", PNG);
    await file("docs/old.md", "---\nid: a\n---\n# A\n\n![Setup](setup.png)");
    const bookStack = fakeBookStack();
    const targets = [{ path: "docs", bookId: 12 }];
    await sync(bookStack, targets);
    await rm(join(cwd, "docs", "old.md"));
    await file("docs/new.md", "---\nid: a\n---\n# A\n\nNo image");

    const reports = await sync(bookStack, targets, {
        deleteOrphans: true,
        dryRun: true,
    });
    expect(statuses(reports)).toEqual([
        "updated page docs/new.md",
        "deleted image docs/new.md",
    ]);
    expect(bookStack.uploads["image-gallery"]).toHaveLength(1);
});

test("fails only the page whose unused upload cannot be deleted", async () => {
    await file("docs/setup.png", PNG);
    await file("docs/a.md", "# A\n\n![Setup](setup.png)");
    await file("docs/b.md", "# B\n\n![Setup](setup.png)");
    const bookStack = fakeBookStack();
    const targets = [{ path: "docs", bookId: 12 }];
    await sync(bookStack, targets);
    const [first] = bookStack.uploads["image-gallery"];
    await file("docs/a.md", "# A\n\nText");
    await file("docs/b.md", "# B\n\nText");
    bookStack.failures[`DELETE /image-gallery/${first.id}`] = "Forbidden";

    const [report] = await sync(bookStack, targets, { deleteOrphans: true });
    expect(statuses([report])).toEqual([
        "updated page docs/a.md",
        "updated page docs/b.md",
        "failed page docs/a.md",
        "deleted image docs/b.md",
    ]);
    expect(bookStack.uploads["image-gallery"]).toEqual([first]);
});
