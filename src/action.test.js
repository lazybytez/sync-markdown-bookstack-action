import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runAction } from "./action.js";

let cwd;
beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "bookstack-action-v2-"));
});
afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
});

async function file(path, contents) {
    const location = join(cwd, path);
    await mkdir(dirname(location), { recursive: true });
    await writeFile(location, contents);
}

function setup(config, respond, overrides = {}) {
    const inputs = {
        url: "https://bookstack.example",
        "token-id": "test-id",
        "token-secret": "token-secret",
        config,
        ...overrides,
    };
    const actions = {
        getInput: vi.fn((name) => inputs[name] ?? ""),
        getBooleanInput: vi.fn((name) => {
            const value = inputs[name] ?? "";
            if (!["true", "false"].includes(value)) {
                throw new TypeError(`Input ${name} is not a boolean`);
            }
            return value === "true";
        }),
        setSecret: vi.fn(),
        setFailed: vi.fn(),
        info: vi.fn(),
        warning: vi.fn(),
        error: vi.fn(),
        group: vi.fn(async (_name, callback) => callback()),
        setOutput: vi.fn(),
    };
    const fetch = vi.fn(async (url, options) => {
        const route = `${options.method} ${url.pathname}`;
        const value = respond(route, options);
        if (value === undefined && route === "GET /api/search") {
            return Response.json({ data: [], total: 0 });
        }
        if (value === undefined) {
            throw new Error(`Unexpected request ${route}`);
        }
        return value instanceof Response ? value : Response.json(value);
    });
    return {
        actions,
        fetch,
        run: () => runAction({ actions, fetch, cwd, repository: "org/repo" }),
    };
}

test("continues after a failing page update and reports it at the end", async () => {
    await file("docs/one.md", "# One\n\nBody");
    await file("docs/two.md", "# Two\n\nBody");
    const { actions, fetch, run } = setup(
        `targets:
  - path: docs
    book-id: 12`,
        (route) =>
            ({
                "GET /api/books/12": {
                    contents: [{ id: 1, type: "page", name: "One" }],
                },
                "GET /api/pages/1": { tags: [] },
                "PUT /api/pages/1": Response.json(
                    { error: { message: "Editing denied" } },
                    { status: 403 },
                ),
                "POST /api/pages": { id: 2 },
            })[route],
        { "delete-orphans": "true" },
    );

    await run();

    expect(
        fetch.mock.calls
            .filter(([, options]) => options.method !== "GET")
            .map(([url, { method }]) => `${method} ${url.pathname}`),
    ).toEqual(["PUT /api/pages/1", "POST /api/pages"]);
    expect(actions.setFailed).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(
            /^BookStack sync failed for 1 item:\ndocs\/one\.md: .*Editing denied/,
        ),
    );
    expect(actions.info.mock.calls).toEqual([
        ["❌ failed page docs/one.md"],
        ["🆕 created page docs/two.md"],
        ["Total: 🆕 1 created, ❌ 1 failed"],
    ]);
    expect(actions.warning).toHaveBeenCalledWith(
        expect.stringContaining("Skipping orphan cleanup"),
        { file: "docs" },
    );
    expect(actions.error).toHaveBeenCalledWith(
        expect.stringContaining("Editing denied"),
        { file: "docs/one.md" },
    );
    expect(Object.fromEntries(actions.setOutput.mock.calls)).toMatchObject({
        created: 1,
        failed: 1,
        total: 2,
    });
    expect(actions.setSecret).toHaveBeenCalledWith("token-secret");
});

test("writes a chapter before its pages and keeps explicit chapter targets flat", async () => {
    await file("docs/ops/deep/deploy.md", "# Deploy\n\nBody");
    await file("flat/deep/reference.md", "Body");
    const { actions, fetch, run } = setup(
        `targets:
  - path: docs
    book-id: 12
  - path: flat
    chapter-id: 9`,
        (route) =>
            ({
                "GET /api/books/12": { contents: [] },
                "GET /api/chapters/9": { book_id: 12 },
                "POST /api/chapters": { id: 3 },
                "POST /api/pages": { id: 5 },
            })[route],
    );

    await run();
    const writes = fetch.mock.calls.filter(
        ([, { method }]) => method === "POST",
    );
    expect(writes.map(([url]) => url.pathname)).toEqual([
        "/api/chapters",
        "/api/pages",
        "/api/pages",
    ]);
    expect(writes.map(([, { body }]) => JSON.parse(body))).toMatchObject([
        { book_id: 12, name: "Ops" },
        { chapter_id: 3, name: "Deploy" },
        { chapter_id: 9, name: "Reference" },
    ]);
    expect(actions.setFailed).not.toHaveBeenCalled();
});

test("reports both files reusing an ID and still syncs the valid target", async () => {
    await file("docs/one.md", "---\nid: reused\n---\nFirst");
    await file("docs/two.md", "---\nid: reused\n---\nSecond");
    await file("other/guide.md", "Guide");
    const { actions, fetch, run } = setup(
        `targets:
  - path: docs
    book-id: 12
  - path: missing
    book-id: 13
  - path: other
    book-id: 14`,
        (route) =>
            ({
                "GET /api/books/12": { contents: [] },
                "GET /api/books/14": { contents: [] },
                "POST /api/pages": { id: 3 },
            })[route],
    );

    await run();
    expect(
        fetch.mock.calls.filter(([, { method }]) => method === "POST"),
    ).toHaveLength(1);
    expect(actions.setFailed).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(
            /(?=.*docs\/one\.md)(?=.*docs\/two\.md)(?=.*missing)/s,
        ),
    );
});

test("reports an invalid config without writing", async () => {
    const { actions, fetch, run } = setup("targets: []", () => undefined);
    await run();
    expect(actions.setFailed).toHaveBeenCalledWith(
        expect.stringContaining("targets must be a non-empty list"),
    );
    expect(fetch).not.toHaveBeenCalled();
});

test("syncs an empty Markdown file with content BookStack accepts", async () => {
    await file("empty.md", "");
    const { actions, fetch, run } = setup(
        "targets: [{path: empty.md, book-id: 12}]",
        (route) =>
            ({
                "GET /api/books/12": { contents: [] },
                "POST /api/pages": { id: 2 },
            })[route],
    );
    await run();
    const write = fetch.mock.calls.find(([, { method }]) => method === "POST");
    expect(JSON.parse(write[1].body)).toMatchObject({
        name: "Empty",
        markdown: "<!-- Empty page -->",
    });
    expect(actions.setFailed).not.toHaveBeenCalled();
});

test("a missing nested target still owns its paths for cleanup", async () => {
    await mkdir(join(cwd, "docs"));
    const page = {
        id: 2,
        name: "Old",
        type: "page",
        book_id: 12,
        tags: [
            { name: "sync-source", value: "docs/archive/old.md" },
            { name: "sync-hash", value: "old" },
            { name: "sync-repo", value: "org/repo" },
        ],
    };
    const { actions, fetch, run } = setup(
        `targets:
  - path: docs
    book-id: 12
  - path: docs/archive
    book-id: 12`,
        (route) =>
            ({
                "GET /api/search": { data: [page], total: 1 },
                "GET /api/books/12": { contents: [page] },
                "GET /api/pages/2": page,
                "DELETE /api/pages/2": new Response(null, { status: 204 }),
            })[route],
        { "delete-orphans": "true" },
    );
    await run();
    expect(fetch.mock.calls.every(([, { method }]) => method === "GET")).toBe(
        true,
    );
    expect(actions.setFailed).toHaveBeenCalledWith(
        expect.stringContaining("docs/archive"),
    );
});

test("continues after a chapter creation fails and names the affected file", async () => {
    await file("docs/a/blocked.md", "A");
    await file("docs/b/allowed.md", "B");
    const { actions, fetch, run } = setup(
        "targets: [{path: docs, book-id: 12}]",
        (route, options) => {
            if (route === "POST /api/chapters") {
                return JSON.parse(options.body).name === "A"
                    ? Response.json(
                          { error: { message: "Denied" } },
                          { status: 403 },
                      )
                    : { id: 5 };
            }
            return {
                "GET /api/books/12": { contents: [] },
                "POST /api/pages": { id: 9 },
            }[route];
        },
    );
    await run();
    const writes = fetch.mock.calls.filter(
        ([, { method }]) => method === "POST",
    );
    expect(writes).toHaveLength(3);
    expect(JSON.parse(writes[2][1].body)).toMatchObject({
        chapter_id: 5,
        name: "Allowed",
    });
    expect(actions.setFailed).toHaveBeenCalledWith(
        expect.stringContaining("docs/a/blocked.md"),
    );
});

function trackedPage(id, source, repo = "org/repo") {
    return {
        id,
        name: `Page ${id}`,
        type: "page",
        book_id: 12,
        chapter_id: null,
        tags: [
            { name: "sync-source", value: source },
            { name: "sync-hash", value: "old" },
            { name: "sync-repo", value: repo },
        ],
    };
}

function writeRoutes(fetch) {
    return fetch.mock.calls
        .filter(([, { method }]) => method !== "GET")
        .map(([url, { method }]) => `${method} ${url.pathname}`);
}

test("deletes the page of a removed file after a successful sync", async () => {
    await file("docs/kept.md", "# Kept\n\nBody");
    const orphan = trackedPage(2, "docs/removed.md");
    const { actions, fetch, run } = setup(
        "targets: [{path: docs, book-id: 12}]",
        (route) =>
            ({
                "GET /api/search": { data: [orphan], total: 1 },
                "GET /api/books/12": { contents: [orphan] },
                "GET /api/pages/2": orphan,
                "POST /api/pages": { id: 3 },
                "DELETE /api/pages/2": new Response(null, { status: 204 }),
            })[route],
        { "delete-orphans": "true" },
    );

    await run();
    expect(writeRoutes(fetch)).toEqual([
        "POST /api/pages",
        "DELETE /api/pages/2",
    ]);
    expect(actions.info).toHaveBeenCalledWith("🗑️ deleted page docs/removed.md");
    expect(actions.setFailed).not.toHaveBeenCalled();
});

test("sends no write request in a dry run and lists every planned change", async () => {
    await file("docs/new.md", "# New\n\nBody");
    const orphan = trackedPage(2, "docs/removed.md");
    const { actions, fetch, run } = setup(
        "targets: [{path: docs, book-id: 12}]",
        (route) =>
            ({
                "GET /api/search": { data: [orphan], total: 1 },
                "GET /api/books/12": { contents: [orphan] },
                "GET /api/pages/2": orphan,
            })[route],
        { "delete-orphans": "true", "dry-run": "true" },
    );

    await run();
    expect(writeRoutes(fetch)).toEqual([]);
    expect(actions.info.mock.calls).toEqual([
        ["Dry run: 🆕 created page docs/new.md"],
        ["Dry run: 🗑️ deleted page docs/removed.md"],
        ["Dry run: 🆕 1 created, 🗑️ 1 deleted"],
    ]);
    expect(actions.setFailed).not.toHaveBeenCalled();
});

test("warns about a page of another repository and creates its own page", async () => {
    await file("docs/guide.md", "# Guide\n\nBody");
    const foreign = trackedPage(4, "docs/guide.md", "other/repo");
    const { actions, fetch, run } = setup(
        "targets: [{path: docs, book-id: 12}]",
        (route) =>
            ({
                "GET /api/search": { data: [foreign], total: 1 },
                "GET /api/books/12": { contents: [foreign] },
                "POST /api/pages": { id: 5 },
            })[route],
    );

    await run();
    expect(writeRoutes(fetch)).toEqual(["POST /api/pages"]);
    expect(actions.warning).toHaveBeenCalledWith(
        'Leaving BookStack page 4 alone: "docs/guide.md" is tracked there by other/repo',
        { file: "docs" },
    );
    expect(actions.setFailed).not.toHaveBeenCalled();
});

test("fails without a repository name when repo-tag is not configured", async () => {
    await file("docs/guide.md", "Body");
    const { actions, fetch } = setup(
        "targets: [{path: docs, book-id: 12}]",
        () => undefined,
    );

    await runAction({ actions, fetch, cwd, repository: "" });
    expect(actions.setFailed).toHaveBeenCalledWith(
        "Set GITHUB_REPOSITORY or configure repo-tag",
    );
    expect(fetch).not.toHaveBeenCalled();
});

test("runs without a repository name when repo-tag is false", async () => {
    await file("docs/guide.md", "Body");
    const { actions, fetch } = setup(
        "repo-tag: false\ntargets: [{path: docs, book-id: 12}]",
        (route) =>
            ({
                "GET /api/books/12": { contents: [] },
                "POST /api/pages": { id: 2 },
            })[route],
    );

    await runAction({ actions, fetch, cwd, repository: "" });
    expect(actions.setFailed).not.toHaveBeenCalled();
    expect(fetch.mock.calls.at(-1)[1].body).not.toContain("sync-repo");
});

test("logs a file name with a line break on one line", async () => {
    await file("docs/x\n::warning::injected.md", "# Injected");
    const { actions, run } = setup(
        "targets: [{path: docs, book-id: 12}]",
        (route) =>
            ({
                "GET /api/books/12": { contents: [] },
                "POST /api/pages": { id: 2 },
            })[route],
    );

    await run();
    expect(actions.info.mock.calls).toEqual([
        ["🆕 created page docs/x\\n::warning::injected.md"],
        ["Total: 🆕 1 created"],
    ]);
});

test.each([
    ["keeps an unused upload without delete-orphans", "false", false, []],
    [
        "deletes an unused upload with delete-orphans",
        "true",
        false,
        ["DELETE /api/image-gallery/39"],
    ],
    [
        "keeps an unused upload when another file in the target failed",
        "true",
        true,
        [],
    ],
])("%s", async (_label, deleteOrphans, otherFails, deletes) => {
    await file("docs/guide.md", "# Guide\n\nNo image any more");
    if (otherFails) {
        await file("docs/broken.md", "---\npriority: 1.5\n---\nBroken");
    }
    const key = createHash("sha256").update("docs/img/old.png").digest("hex");
    const nonce = "f".repeat(32);
    const page = {
        ...trackedPage(2, "docs/guide.md"),
        name: "Guide",
        markdown: "No image any more",
    };
    page.tags.push({
        name: "sync-asset",
        value: `i1:39:${key}:${"a".repeat(64)}:png:${nonce}`,
    });
    const image = {
        id: 39,
        name: `sync-${nonce}.png`,
        type: "gallery",
        uploaded_to: 2,
        url: "https://bookstack.example/uploads/old.png",
    };
    const { actions, fetch, run } = setup(
        "targets: [{path: docs, book-id: 12}]",
        (route) =>
            ({
                "GET /api/search": { data: [page], total: 1 },
                "GET /api/books/12": { contents: [page] },
                "GET /api/image-gallery": { data: [image], total: 1 },
                "PUT /api/pages/2": { id: 2 },
                "GET /api/pages/2": page,
                "GET /api/image-gallery/39": image,
                "DELETE /api/image-gallery/39": new Response(null, {
                    status: 204,
                }),
            })[route],
        { "delete-orphans": deleteOrphans },
    );

    await run();
    expect(
        writeRoutes(fetch).filter((route) => route.startsWith("DELETE")),
    ).toEqual(deletes);
    expect(actions.setFailed).toHaveBeenCalledTimes(otherFails ? 1 : 0);
    const pageLines = actions.info.mock.calls.filter(([line]) =>
        line.endsWith("page docs/guide.md"),
    );
    expect(pageLines).toHaveLength(1);
});
