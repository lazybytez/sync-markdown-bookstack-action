import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanupTarget } from "./cleanup.js";
import { createWriteController } from "./writes.js";

const repoTag = "org/repo";
let workspace;

beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "bookstack-cleanup-"));
    await mkdir(join(workspace, "docs", "nested"), { recursive: true });
    await mkdir(join(workspace, "docs", "kept"), { recursive: true });
    await writeFile(join(workspace, "docs", "present.md"), "Keep");
});

afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
});

function tracked(
    id,
    source,
    { repo = repoTag, syncId, chapterId = null } = {},
) {
    const tags = [
        { name: "sync-source", value: source },
        { name: "sync-hash", value: "hash" },
    ];
    if (repo !== null) {
        tags.push({ name: "sync-repo", value: repo });
    }
    if (syncId !== undefined) {
        tags.push({ name: "sync-id", value: syncId });
    }
    return { id, name: `Item ${id}`, book_id: 1, chapter_id: chapterId, tags };
}

function setup({ pages = [], chapters = [], dryRun = false, current } = {}) {
    const inventory = { bookId: 1, pages, chapters };
    const byPath = new Map([
        ...pages.map((page) => [`/pages/${page.id}`, page]),
        ...chapters.map((chapter) => [
            `/chapters/${chapter.id}`,
            { ...chapter, pages: [] },
        ]),
        ...Object.entries(current ?? {}),
    ]);
    const request = vi.fn(async (method, path) =>
        method === "GET" ? byPath.get(path) : undefined,
    );
    const onOperation = vi.fn();
    const warn = vi.fn();
    const root = join(workspace, "docs");
    const options = {
        client: { request },
        inventory,
        workspace,
        root,
        targetPaths: [root, join(root, "nested")],
        repoTag,
        deleteOrphans: true,
        hasFailures: false,
        perform: createWriteController({ dryRun, onOperation }),
        warn,
    };
    return { options, request, onOperation, warn, inventory };
}

function deletes(request) {
    return request.mock.calls
        .filter(([method]) => method === "DELETE")
        .map(([, path]) => path);
}

test("deletes nothing and reads nothing unless delete-orphans is set", async () => {
    const { options, request } = setup({ pages: [tracked(1, "docs/gone.md")] });

    await cleanupTarget({ ...options, deleteOrphans: false });
    expect(request).not.toHaveBeenCalled();
});

test("deletes the page of a removed file but keeps a hand-written page", async () => {
    const manual = {
        id: 2,
        name: "Manual",
        book_id: 1,
        chapter_id: null,
        tags: [],
    };
    const { options, request, onOperation, inventory } = setup({
        pages: [tracked(1, "docs/gone.md"), manual],
    });

    await cleanupTarget(options);
    expect(deletes(request)).toEqual(["/pages/1"]);
    expect(onOperation).toHaveBeenCalledWith({
        status: "deleted",
        kind: "page",
        source: "docs/gone.md",
        name: "Item 1",
        id: 1,
    });
    expect(inventory.pages).toEqual([manual]);
});

test.each([
    ["the source file still exists", tracked(3, "docs/present.md")],
    [
        "another repository owns it",
        tracked(4, "docs/gone.md", { repo: "other/repo" }),
    ],
    ["it has no repository tag", tracked(4, "docs/gone.md", { repo: null })],
    ["a nested target owns the source", tracked(5, "docs/nested/gone.md")],
    ["the source is outside the target", tracked(6, "other/gone.md")],
    [
        "the page ID is still in use",
        tracked(10, "docs/moved.md", { syncId: "kept" }),
    ],
    [
        "the page ID is not an integer",
        { ...tracked(11, "docs/gone.md"), id: "11" },
    ],
])("keeps a page when %s", async (_label, page) => {
    const { options, request } = setup({ pages: [page] });

    await cleanupTarget({ ...options, activeIds: new Set(["kept"]) });
    expect(deletes(request)).toEqual([]);
});

test.each([
    ["is absolute", () => join(workspace, "docs", "gone.md")],
    [
        "leaves the repository and comes back",
        () => `../${basename(workspace)}/docs/gone.md`,
    ],
    ["is not normalized", () => "docs/./gone.md"],
    ["contains an empty segment", () => "docs//gone.md"],
    ["uses backslashes", () => "docs/old\\gone.md"],
    ["starts with a drive letter", () => "C:docs/gone.md", true],
])(
    "keeps a page whose source %s, although it points to a missing file in the target",
    async (_label, source, rootTarget = false) => {
        const { options, request } = setup({ pages: [tracked(1, source())] });
        const root = rootTarget
            ? { root: workspace, targetPaths: [workspace] }
            : {};

        await cleanupTarget({ ...options, ...root });
        expect(deletes(request)).toEqual([]);
    },
);

test("fails instead of deleting when the source cannot be checked", async () => {
    const { options, request } = setup({
        pages: [tracked(1, "docs/present.md/gone.md")],
    });

    await expect(cleanupTarget(options)).rejects.toMatchObject({
        code: "ENOTDIR",
    });
    expect(deletes(request)).toEqual([]);
});

test.each([
    [
        "was retagged by another repository",
        tracked(1, "docs/gone.md", { repo: "other/repo" }),
    ],
    ["moved to another book", { ...tracked(1, "docs/gone.md"), book_id: 2 }],
    ["has a new source", tracked(1, "docs/present.md")],
    ["was replaced by another page", tracked(2, "docs/gone.md")],
    ["no longer exists", undefined],
])(
    "keeps a page that %s since the inventory was read",
    async (_label, page) => {
        const { options, request } = setup({
            pages: [tracked(1, "docs/gone.md")],
            current: { "/pages/1": page },
        });

        await cleanupTarget(options);
        expect(deletes(request)).toEqual([]);
    },
);

test.each([
    [
        { hasFailures: true },
        "Skipping orphan cleanup because an item in this target failed",
    ],
    [
        { repoTag: false },
        "Skipping orphan cleanup because repo-tag is disabled",
    ],
])("skips cleanup and explains why for %o", async (override, message) => {
    const { options, request, warn } = setup({
        pages: [tracked(1, "docs/gone.md")],
    });

    await cleanupTarget({ ...options, ...override });
    expect(request).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(message);
});

test("deletes a chapter whose directory is gone once its pages are deleted", async () => {
    const page = tracked(1, "docs/old/gone.md", { chapterId: 9 });
    const { options, request, onOperation } = setup({
        pages: [page],
        chapters: [tracked(9, "docs/old")],
        current: {
            "/chapters/9": {
                ...tracked(9, "docs/old"),
                pages: [{ id: 1, name: "Item 1" }],
            },
        },
    });

    await cleanupTarget(options);
    expect(deletes(request)).toEqual(["/pages/1", "/chapters/9"]);
    expect(onOperation).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "deleted", kind: "chapter", id: 9 }),
    );
});

test("removes only the deleted chapter from the inventory", async () => {
    const manual = {
        id: 2,
        name: "Manual",
        book_id: 1,
        chapter_id: null,
        tags: [],
    };
    const { options, inventory } = setup({
        pages: [manual],
        chapters: [tracked(9, "docs/old")],
    });

    await cleanupTarget(options);
    expect(inventory.pages).toEqual([manual]);
    expect(inventory.chapters).toEqual([]);
});

test("keeps a chapter that still contains other pages and lists them", async () => {
    const { options, request, warn } = setup({
        chapters: [tracked(9, "docs/old")],
        current: {
            "/chapters/9": {
                ...tracked(9, "docs/old"),
                pages: [{ id: 2, name: "Manual note" }],
            },
        },
    });

    await cleanupTarget(options);
    expect(deletes(request)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
        'Keeping chapter "Item 9" (9) because it still contains "Manual note" (2)',
    );
});

test.each([
    ["the chapter directory still exists", tracked(9, "docs/kept"), undefined],
    [
        "the chapter is not tracked by this repository",
        tracked(9, "docs/old", { repo: "other/repo" }),
        undefined,
    ],
    [
        "the chapter was retagged since the inventory was read",
        tracked(9, "docs/old"),
        { ...tracked(9, "docs/old", { repo: "other/repo" }), pages: [] },
    ],
    [
        "BookStack does not return the chapter pages",
        tracked(9, "docs/old"),
        tracked(9, "docs/old"),
    ],
])("keeps a chapter when %s", async (_label, chapter, current) => {
    const { options, request } = setup({
        chapters: [chapter],
        current: current ? { "/chapters/9": current } : {},
    });

    await cleanupTarget(options);
    expect(deletes(request)).toEqual([]);
});

test("cleans only pages of the target chapter and never chapters for a chapter target", async () => {
    const { options, request } = setup({
        pages: [
            tracked(1, "docs/gone.md", { chapterId: 5 }),
            tracked(2, "docs/other-gone.md", { chapterId: 6 }),
        ],
        chapters: [tracked(9, "docs/old")],
    });

    await cleanupTarget({ ...options, chapterId: 5 });
    expect(request.mock.calls).toEqual([
        ["GET", "/pages/1"],
        ["DELETE", "/pages/1"],
    ]);
});

test("keeps a page that moved out of the target chapter since the inventory was read", async () => {
    const { options, request } = setup({
        pages: [tracked(1, "docs/gone.md", { chapterId: 5 })],
        current: { "/pages/1": tracked(1, "docs/gone.md", { chapterId: 6 }) },
    });

    await cleanupTarget({ ...options, chapterId: 5 });
    expect(deletes(request)).toEqual([]);
});

test("plans page and chapter deletions in a dry run without writing", async () => {
    const page = tracked(1, "docs/old/gone.md", { chapterId: 9 });
    const { options, request, onOperation } = setup({
        dryRun: true,
        pages: [page],
        chapters: [tracked(9, "docs/old")],
        current: {
            "/chapters/9": {
                ...tracked(9, "docs/old"),
                pages: [{ id: 1, name: "Item 1" }],
            },
        },
    });

    await cleanupTarget(options);
    expect(deletes(request)).toEqual([]);
    expect(onOperation.mock.calls.map(([{ kind, id }]) => [kind, id])).toEqual([
        ["page", 1],
        ["chapter", 9],
    ]);
});

test("skips cleanup when another target of the book failed", async () => {
    const { options, request, warn } = setup({
        pages: [tracked(1, "docs/gone.md")],
    });

    await cleanupTarget({ ...options, bookHasFailures: true });
    expect(request).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
        "Skipping orphan cleanup because another target of this book failed",
    );
});
