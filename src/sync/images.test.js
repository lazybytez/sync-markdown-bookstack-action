import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deleteUnusedImages } from "./image-cleanup.js";
import { syncPageWithImages } from "./images.js";
import { createWriteController } from "./writes.js";

const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XzWQAAAAASUVORK5CYII=",
    "base64",
);
let workspace;
beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "bookstack-images-"));
    await mkdir(join(workspace, "docs", "img"), { recursive: true });
    await writeFile(join(workspace, "docs", "img", "setup.png"), PNG);
});
afterEach(async () => rm(workspace, { recursive: true, force: true }));

function setup(markdown) {
    const page = {
        name: "Guide",
        source: "docs/guide.md",
        tags: [],
        priority: 0,
        markdown,
    };
    const inventory = { bookId: 6, chapters: [], pages: [] };
    const gallery = [];
    const state = { rejectFinalUpdate: false };
    const request = vi.fn(async (method, path, options) => {
        if (method === "POST" && path === "/pages") {
            return { id: 42 };
        }
        if (method === "POST" && path === "/image-gallery") {
            const { body } = options;
            expect(body.get("uploaded_to")).toBe("42");
            expect(body.get("type")).toBe("gallery");
            expect(
                Buffer.from(await body.get("image").arrayBuffer()).subarray(
                    0,
                    PNG.length,
                ),
            ).toEqual(PNG);
            const image = {
                id: 39 + gallery.length,
                name: body.get("name"),
                type: "gallery",
                uploaded_to: 42,
                url: `https://bookstack.example/setup${gallery.length || ""}.png`,
            };
            gallery.push(image);
            return image;
        }
        if (method === "PUT" && path === "/pages/42") {
            if (state.rejectFinalUpdate && options.body.markdown) {
                throw new Error("Page update interrupted");
            }
            return { id: 42 };
        }
        if (method === "GET" && path === "/pages/42") {
            return inventory.pages[0];
        }
        if (method === "GET" && path === "/image-gallery/39") {
            return gallery[0];
        }
        if (method === "POST" && path === "/image-gallery/39") {
            expect(options.body.get("_method")).toBe("PUT");
            state.replacedBytes = Buffer.from(
                await options.body.get("image").arrayBuffer(),
            );
            return gallery[0];
        }
        throw new Error(`Unexpected ${method} ${path}`);
    });
    const list = vi.fn(async () => gallery);
    const perform = async (_operation, write) => write();
    return {
        client: { request, list },
        read: request,
        list,
        gallery,
        state,
        inventory,
        page,
        perform,
        repoTag: "owner/repo",
        workspace,
        file: join(workspace, page.source),
    };
}

test("creates the page, uploads only parsed relative image destinations, and reuses unchanged uploads", async () => {
    const fixture = setup(
        "![Setup](img/setup.png)\n\n![Remote](https://example.com/p.png)\n\n`![Code](img/no.png)`",
    );
    await expect(syncPageWithImages(fixture)).resolves.toMatchObject({
        id: 42,
        status: "created",
    });
    expect(
        fixture.read.mock.calls.map(([method, path]) => [method, path]),
    ).toEqual([
        ["POST", "/pages"],
        ["PUT", "/pages/42"],
        ["POST", "/image-gallery"],
        ["PUT", "/pages/42"],
    ]);
    const { markdown, tags } = fixture.read.mock.calls[3][2].body;
    expect(markdown).toContain("![Setup](https://bookstack.example/setup.png)");
    expect(markdown).toContain("![Remote](https://example.com/p.png)");
    expect(markdown).toContain("`![Code](img/no.png)`");
    expect(tags).toContainEqual(
        expect.objectContaining({
            name: "sync-asset",
            value: expect.stringContaining("39"),
        }),
    );
    fixture.read.mockClear();
    await expect(syncPageWithImages(fixture)).resolves.toMatchObject({
        id: 42,
        status: "skipped",
    });
    expect(fixture.read).not.toHaveBeenCalled();
});

test("handles reference images without rewriting plain links that share their definition", async () => {
    const fixture = setup(
        '![Setup][photo]\n\n[Open file][photo]\n\n[photo]: <img/setup.png> "Screenshot"',
    );
    await syncPageWithImages(fixture);
    expect(fixture.read.mock.calls[3][2].body.markdown).toContain(
        '![Setup](https://bookstack.example/setup.png "Screenshot")',
    );
    expect(fixture.read.mock.calls[3][2].body.markdown).toContain(
        "[Open file][photo]",
    );
    expect(fixture.read.mock.calls[3][2].body.markdown).toContain(
        "[photo]: <img/setup.png>",
    );
});

test("never uploads a symlink to an image outside the workspace", async () => {
    const outside = await mkdtemp(join(tmpdir(), "bookstack-images-outside-"));
    try {
        await writeFile(join(outside, "outside.png"), "external");
        await symlink(
            join(outside, "outside.png"),
            join(workspace, "docs", "img", "escape.png"),
        );
        const fixture = setup("![Escape](img/escape.png)");
        await expect(syncPageWithImages(fixture)).rejects.toThrow(
            /outside the workspace/,
        );
        expect(fixture.read).not.toHaveBeenCalled();
    } finally {
        await rm(outside, { recursive: true, force: true });
    }
});

test("rejects mislabeled image content before any BookStack request", async () => {
    await writeFile(
        join(workspace, "docs", "img", "setup.png"),
        "not an image",
    );
    const fixture = setup("![Setup](img/setup.png)");
    await expect(syncPageWithImages(fixture)).rejects.toThrow(
        /contents.*image format/,
    );
    expect(fixture.read).not.toHaveBeenCalled();
});

test("deletes only ledger-owned uploads no longer referenced by the owning page", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    fixture.gallery.push({
        id: 99,
        name: "manual.png",
        type: "gallery",
        uploaded_to: 42,
        url: "https://bookstack.example/manual.png",
    });
    fixture.page.markdown = "No image";
    const result = await syncPageWithImages(fixture);
    expect(result.unusedImages.map(({ id }) => id)).toEqual([39]);
    fixture.read.mockImplementation(
        async (method, path) =>
            ({
                "GET /pages/42": {
                    ...fixture.inventory.pages[0],
                    markdown: "No image",
                },
                "GET /image-gallery/39": fixture.gallery[0],
            })[`${method} ${path}`],
    );
    fixture.read.mockClear();
    await deleteUnusedImages({
        ...fixture,
        pageId: 42,
        source: fixture.page.source,
        unusedImages: result.unusedImages,
    });
    expect(
        fixture.read.mock.calls.map(([method, path]) => [method, path]),
    ).toEqual([
        ["GET", "/pages/42"],
        ["GET", "/image-gallery/39"],
        ["DELETE", "/image-gallery/39"],
        ["PUT", "/pages/42"],
    ]);
    const { tags } = fixture.read.mock.calls[3][2].body;
    expect(tags.map(({ name }) => name)).not.toContain("sync-asset");
    expect(tags).toContainEqual({
        name: "sync-source",
        value: "docs/guide.md",
    });
});

test("keeps the records of uploads that a dry run would delete", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    fixture.page.markdown = "No image";
    const result = await syncPageWithImages(fixture);
    fixture.read.mockImplementation(
        async (method, path) =>
            ({
                "GET /pages/42": fixture.inventory.pages[0],
                "GET /image-gallery/39": fixture.gallery[0],
            })[`${method} ${path}`],
    );
    fixture.read.mockClear();
    await deleteUnusedImages({
        ...fixture,
        pageId: 42,
        source: fixture.page.source,
        unusedImages: result.unusedImages,
        markdown: result.markdown,
        dryRun: true,
        perform: createWriteController({ dryRun: true }),
    });
    expect(fixture.read.mock.calls.map(([method]) => method)).toEqual([
        "GET",
        "GET",
    ]);
});

test("dry run plans a page and image without sending either write", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    const onOperation = vi.fn();
    await expect(
        syncPageWithImages({
            ...fixture,
            dryRun: true,
            perform: createWriteController({ dryRun: true, onOperation }),
        }),
    ).resolves.toMatchObject({ status: "created" });
    expect(fixture.read).not.toHaveBeenCalled();
    expect(onOperation).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "image", status: "created" }),
    );
});

function sha256(value) {
    return createHash("sha256").update(value).digest("hex");
}

function uploads(fixture) {
    return fixture.read.mock.calls.filter(
        ([method, path]) => method === "POST" && path === "/image-gallery",
    );
}

test.each([
    [
        "inside Git metadata",
        ".git/setup.png",
        "image resolves inside Git metadata",
    ],
    [
        "outside the workspace",
        "../../outside.png",
        "image resolves outside the workspace",
    ],
])("rejects an image %s before any request", async (_label, link, message) => {
    await mkdir(join(workspace, "docs", ".git"));
    await writeFile(join(workspace, "docs", ".git", "setup.png"), PNG);
    const fixture = setup(`![Setup](${link})`);

    await expect(syncPageWithImages(fixture)).rejects.toThrow(
        `Could not read image "${link}": ${message}`,
    );
    expect(fixture.read).not.toHaveBeenCalled();
});

test("rejects an image larger than BookStack accepts before reading it", async () => {
    const file = await open(join(workspace, "docs", "img", "big.png"), "w");
    await file.truncate(50_000 * 1024 + 1);
    await file.close();
    const fixture = setup("![Big](img/big.png)");

    await expect(syncPageWithImages(fixture)).rejects.toThrow(
        "image must be a regular file no larger than 50000 KiB",
    );
    expect(fixture.read).not.toHaveBeenCalled();
});

test("does not trust an upload ledger on a page it adopts", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    const key = sha256("docs/img/setup.png");
    fixture.inventory.pages.push({
        id: 42,
        name: "Guide",
        chapter_id: null,
        tags: [
            {
                name: "sync-asset",
                value: `i1:7:${key}:${sha256(PNG)}:png:${"f".repeat(32)}`,
            },
        ],
    });

    const result = await syncPageWithImages(fixture);
    expect(result.status).toBe("adopted");
    expect(fixture.list).not.toHaveBeenCalled();
    expect(uploads(fixture)).toHaveLength(1);
});

async function unusedUpload(current, options = {}) {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    fixture.page.markdown = "No image";
    const result = await syncPageWithImages(fixture);
    const page = { ...fixture.inventory.pages[0], markdown: "No image" };
    const responses = {
        "GET /pages/42": page,
        "GET /image-gallery/39": fixture.gallery[0],
        ...current(page, fixture.gallery[0]),
    };
    fixture.read.mockReset();
    fixture.read.mockImplementation(
        async (method, path) => responses[`${method} ${path}`],
    );
    await deleteUnusedImages({
        ...fixture,
        pageId: 42,
        source: fixture.page.source,
        unusedImages: result.unusedImages,
        ...options,
    });
    return fixture.read.mock.calls.map(([method, path]) => `${method} ${path}`);
}

test.each([
    [
        "was uploaded by hand under another name",
        (_page, image) => ({
            "GET /image-gallery/39": { ...image, name: "manual.png" },
        }),
    ],
    [
        "is still referenced by the page HTML",
        (page, image) => ({
            "GET /pages/42": { ...page, html: `<img src="${image.url}">` },
        }),
    ],
    [
        "belongs to a page retagged by another repository",
        (page) => ({
            "GET /pages/42": {
                ...page,
                tags: page.tags.map((tag) =>
                    tag.name === "sync-repo"
                        ? { ...tag, value: "other/repo" }
                        : tag,
                ),
            },
        }),
    ],
    [
        "belongs to a page that BookStack returns with another ID",
        (page) => ({ "GET /pages/42": { ...page, id: 43 } }),
    ],
    [
        "belongs to a page that now tracks another source",
        (page) => ({
            "GET /pages/42": {
                ...page,
                tags: page.tags.map((tag) =>
                    tag.name === "sync-source"
                        ? { ...tag, value: "docs/other.md" }
                        : tag,
                ),
            },
        }),
    ],
    [
        "is no longer in the ledger of the page",
        (page) => ({
            "GET /pages/42": {
                ...page,
                tags: page.tags.filter(({ name }) => name !== "sync-asset"),
            },
        }),
    ],
    [
        "has another ledger entry on the page",
        (page) => ({
            "GET /pages/42": {
                ...page,
                tags: page.tags.map((tag) =>
                    tag.name === "sync-asset"
                        ? {
                              ...tag,
                              value: tag.value
                                  .split(":")
                                  .with(3, "c".repeat(64))
                                  .join(":"),
                          }
                        : tag,
                ),
            },
        }),
    ],
    [
        "is shown as a thumbnail in the page HTML",
        (page, image) => ({
            "GET /image-gallery/39": {
                ...image,
                thumbs: {
                    display: "https://bookstack.example/thumbs/setup.png",
                },
            },
            "GET /pages/42": {
                ...page,
                html: '<img src="https://bookstack.example/thumbs/setup.png">',
            },
        }),
    ],
])("keeps an unused upload that %s", async (_label, current) => {
    const calls = await unusedUpload(current);

    expect(calls).not.toContain("DELETE /image-gallery/39");
});

test("checks the planned Markdown instead of the page in a dry run", async () => {
    const calls = await unusedUpload(() => ({}), {
        dryRun: true,
        markdown: "![Kept](https://bookstack.example/setup.png)",
    });

    expect(calls).not.toContain("DELETE /image-gallery/39");
});

test("deletes nothing without repository tracking", async () => {
    const calls = await unusedUpload(() => ({}), { repoTag: false });

    expect(calls).toEqual([]);
});

test("uploads again when the recorded upload no longer matches its gallery image", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    fixture.gallery[0].name = "renamed.png";

    await syncPageWithImages(fixture);
    expect(uploads(fixture)).toHaveLength(2);
});

test("uploads an image linked twice once and rewrites both links", async () => {
    const fixture = setup("![One](img/setup.png)\n\n![Two](img/setup.png)");

    const result = await syncPageWithImages(fixture);
    expect(uploads(fixture)).toHaveLength(1);
    expect(result.markdown).toBe(
        "![One](https://bookstack.example/setup.png)\n\n![Two](https://bookstack.example/setup.png)",
    );
});

test("keeps an old upload that the Markdown now links by its URL", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    fixture.page.markdown = "![Setup](https://bookstack.example/setup.png)";

    const result = await syncPageWithImages(fixture);
    expect(result.unusedImages).toEqual([]);
});

test.each([
    ["an ID that is not a number", (image) => ({ ...image, id: "39" })],
    [
        "an image attached to another page",
        (image) => ({ ...image, uploaded_to: 7 }),
    ],
])("fails when BookStack answers an upload with %s", async (_label, change) => {
    const fixture = setup("![Setup](img/setup.png)");
    const answer = fixture.read.getMockImplementation();
    fixture.read.mockImplementation(async (method, path, options) => {
        const result = await answer(method, path, options);
        return path === "/image-gallery" ? change(result) : result;
    });

    await expect(syncPageWithImages(fixture)).rejects.toThrow(
        'BookStack did not return a valid gallery image for "docs/img/setup.png"',
    );
});

test("plans one upload for an image linked twice in a dry run", async () => {
    const fixture = setup("![One](img/setup.png)\n\n![Two](img/setup.png)");
    const onOperation = vi.fn();

    await syncPageWithImages({
        ...fixture,
        dryRun: true,
        perform: createWriteController({ dryRun: true, onOperation }),
    });
    expect(
        onOperation.mock.calls.filter(([{ kind }]) => kind === "image"),
    ).toHaveLength(1);
});

test("persists an upload intent before sending new image bytes", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    expect(
        fixture.read.mock.calls.map(([method, path]) => [method, path]),
    ).toEqual([
        ["POST", "/pages"],
        ["PUT", "/pages/42"],
        ["POST", "/image-gallery"],
        ["PUT", "/pages/42"],
    ]);
    expect(fixture.read.mock.calls[1][2].body.tags).toContainEqual(
        expect.objectContaining({ name: "sync-asset-pending" }),
    );
    expect(
        fixture.read.mock.calls[3][2].body.tags.some(
            ({ name }) => name === "sync-asset-pending",
        ),
    ).toBe(false);
});

test("recovers the same upload after the final page update fails", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    fixture.state.rejectFinalUpdate = true;
    await expect(syncPageWithImages(fixture)).rejects.toThrow(
        "Page update interrupted",
    );
    expect(fixture.gallery).toHaveLength(1);
    expect(fixture.inventory.pages[0].tags).toContainEqual(
        expect.objectContaining({ name: "sync-asset-pending" }),
    );

    fixture.state.rejectFinalUpdate = false;
    fixture.read.mockClear();
    await expect(syncPageWithImages(fixture)).resolves.toMatchObject({
        status: "updated",
    });
    expect(fixture.gallery).toHaveLength(1);
    expect(
        fixture.read.mock.calls.map(([method, path]) => [method, path]),
    ).toEqual([["PUT", "/pages/42"]]);
    expect(fixture.inventory.pages[0].tags).toContainEqual(
        expect.objectContaining({ name: "sync-asset" }),
    );
});

test("replaces changed bytes through the same owned gallery image ID", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    await writeFile(
        join(workspace, "docs", "img", "setup.png"),
        Buffer.concat([PNG, Buffer.from([0])]),
    );
    fixture.read.mockClear();

    await expect(syncPageWithImages(fixture)).resolves.toMatchObject({
        status: "updated",
    });
    expect(
        fixture.read.mock.calls.map(([method, path]) => [method, path]),
    ).toEqual([
        ["GET", "/pages/42"],
        ["GET", "/image-gallery/39"],
        ["PUT", "/pages/42"],
        ["POST", "/image-gallery/39"],
        ["PUT", "/pages/42"],
    ]);
    expect(fixture.gallery).toHaveLength(1);
    fixture.read.mockClear();
    await expect(syncPageWithImages(fixture)).resolves.toMatchObject({
        status: "skipped",
    });
    expect(fixture.read).not.toHaveBeenCalled();
});

test("a gallery image without a recorded ID is never replaced even if its name matches", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    fixture.gallery.push({
        id: 90,
        name: "setup.png",
        uploaded_to: 42,
        type: "gallery",
        url: "https://bookstack.example/manual.png",
    });
    await syncPageWithImages(fixture);
    expect(fixture.gallery[0]).toMatchObject({ id: 90, name: "setup.png" });
    expect(
        fixture.read.mock.calls.some(
            ([, path]) => path === "/image-gallery/90",
        ),
    ).toBe(false);
});

test("reconciles an interrupted replacement even when the source reverts", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    const image = join(workspace, "docs", "img", "setup.png");
    const changed = Buffer.concat([PNG, Buffer.from([0])]);
    await writeFile(image, changed);
    fixture.state.rejectFinalUpdate = true;
    await expect(syncPageWithImages(fixture)).rejects.toThrow(
        "Page update interrupted",
    );
    expect(fixture.state.replacedBytes).toEqual(changed);
    expect(fixture.inventory.pages[0].tags).toContainEqual({
        name: "sync-asset-pending",
        value: "r1:39",
    });

    await writeFile(image, PNG);
    fixture.state.rejectFinalUpdate = false;
    await syncPageWithImages(fixture);
    expect(fixture.state.replacedBytes).toEqual(PNG);
    expect(fixture.gallery).toHaveLength(1);
    expect(
        fixture.inventory.pages[0].tags.some(
            ({ name }) => name === "sync-asset-pending",
        ),
    ).toBe(false);
});

function withTag(fixture, name, change) {
    const page = fixture.inventory.pages[0];
    return {
        ...page,
        tags: page.tags.map((tag) =>
            tag.name === name ? { ...tag, value: change(tag.value) } : tag,
        ),
    };
}

function overrideRequests(fixture, overrides) {
    const original = fixture.read.getMockImplementation();
    fixture.read.mockImplementation(async (method, path, options) => {
        const route = `${method} ${path}`;
        return Object.hasOwn(overrides, route)
            ? overrides[route]()
            : original(method, path, options);
    });
}

test.each([
    [
        "the page was retagged by another repository",
        (fixture) => ({
            "GET /pages/42": () => ({
                ...fixture.inventory.pages[0],
                tags: fixture.inventory.pages[0].tags.map((tag) =>
                    tag.name === "sync-repo"
                        ? { ...tag, value: "other/repo" }
                        : tag,
                ),
            }),
        }),
        "Gallery image ownership changed during sync",
    ],
    [
        "the gallery image moved to another page",
        (fixture) => ({
            "GET /image-gallery/39": () => ({
                ...fixture.gallery[0],
                uploaded_to: 7,
            }),
        }),
        "Gallery image changed during sync",
    ],
    [
        "BookStack returns the page with another ID",
        (fixture) => ({
            "GET /pages/42": () => ({ ...fixture.inventory.pages[0], id: 43 }),
        }),
        "Gallery image ownership changed during sync",
    ],
    [
        "the page now tracks another source",
        (fixture) => ({
            "GET /pages/42": () =>
                withTag(fixture, "sync-source", () => "docs/other.md"),
        }),
        "Gallery image ownership changed during sync",
    ],
    [
        "the ledger no longer records the image",
        (fixture) => ({
            "GET /pages/42": () => ({
                ...fixture.inventory.pages[0],
                tags: fixture.inventory.pages[0].tags.filter(
                    ({ name }) => name !== "sync-asset",
                ),
            }),
        }),
        "Gallery image ownership changed during sync",
    ],
    [
        "the ledger records other content for the image",
        (fixture) => ({
            "GET /pages/42": () =>
                withTag(fixture, "sync-asset", (value) =>
                    value.split(":").with(3, "c".repeat(64)).join(":"),
                ),
        }),
        "Gallery image ownership changed during sync",
    ],
])("does not replace an image when %s", async (_label, overrides, message) => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    await writeFile(
        join(workspace, "docs", "img", "setup.png"),
        Buffer.concat([PNG, Buffer.from([0])]),
    );
    overrideRequests(fixture, overrides(fixture));

    await expect(syncPageWithImages(fixture)).rejects.toThrow(message);
    expect(
        fixture.read.mock.calls.some(
            ([method, path]) =>
                method === "POST" && path === "/image-gallery/39",
        ),
    ).toBe(false);
});

async function pageWithPendingUpload(galleryImages) {
    const fixture = setup("No image");
    await syncPageWithImages(fixture);
    const nonce = "a".repeat(32);
    fixture.inventory.pages[0].tags.push({
        name: "sync-asset-pending",
        value: `u1:${sha256("docs/img/setup.png")}:${sha256(PNG)}:png:${nonce}`,
    });
    for (const id of galleryImages) {
        fixture.gallery.push({
            id,
            name: `sync-${nonce}.png`,
            type: "gallery",
            uploaded_to: 42,
            url: `https://bookstack.example/pending-${id}.png`,
        });
    }
    fixture.page.markdown = "![Setup](img/setup.png)";
    fixture.read.mockClear();
    return fixture;
}

test("fails when two gallery images match one pending upload", async () => {
    const fixture = await pageWithPendingUpload([50, 51]);

    await expect(syncPageWithImages(fixture)).rejects.toThrow(
        "BookStack returned an ambiguous gallery upload for a pending image",
    );
});

test("uploads a new image instead of replacing a recovered upload the ledger never recorded", async () => {
    const fixture = await pageWithPendingUpload([50]);
    await writeFile(
        join(workspace, "docs", "img", "setup.png"),
        Buffer.concat([PNG, Buffer.from([0])]),
    );

    await syncPageWithImages(fixture);
    const routes = fixture.read.mock.calls.map(
        ([method, path]) => `${method} ${path}`,
    );
    expect(routes).toContain("POST /image-gallery");
    expect(routes).not.toContain("POST /image-gallery/50");
});

async function changedImage() {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    const changed = Buffer.concat([PNG, Buffer.from([0])]);
    await writeFile(join(workspace, "docs", "img", "setup.png"), changed);
    fixture.read.mockClear();
    return { fixture, changed };
}

function routes(fixture) {
    return fixture.read.mock.calls.map(([method, path]) => `${method} ${path}`);
}

test("fails when BookStack answers a replacement with another image", async () => {
    const { fixture } = await changedImage();
    overrideRequests(fixture, {
        "POST /image-gallery/39": () => ({ ...fixture.gallery[0], id: 40 }),
    });

    await expect(syncPageWithImages(fixture)).rejects.toThrow(
        'BookStack did not return a valid gallery image for "docs/img/setup.png"',
    );
});

test("keeps the upload URL when a dry run plans a replacement", async () => {
    const { fixture } = await changedImage();

    const result = await syncPageWithImages({
        ...fixture,
        dryRun: true,
        perform: createWriteController({ dryRun: true }),
    });
    expect(result.markdown).toBe(
        "![Setup](https://bookstack.example/setup.png)",
    );
});

test("adds the replacement intent to the tags BookStack returns now", async () => {
    const { fixture } = await changedImage();
    const reviewed = { name: "reviewed", value: "" };
    overrideRequests(fixture, {
        "GET /pages/42": () => ({
            ...fixture.inventory.pages[0],
            tags: [...fixture.inventory.pages[0].tags, reviewed],
        }),
    });

    await syncPageWithImages(fixture);
    const intent = fixture.read.mock.calls.find(
        ([method, path]) => method === "PUT" && path === "/pages/42",
    );
    expect(intent[2].body.tags).toEqual(
        expect.arrayContaining([
            reviewed,
            { name: "sync-asset-pending", value: "r1:39" },
        ]),
    );
});

test("does not announce a replacement twice", async () => {
    const { fixture } = await changedImage();
    overrideRequests(fixture, {
        "GET /pages/42": () => ({
            ...fixture.inventory.pages[0],
            tags: [
                ...fixture.inventory.pages[0].tags,
                { name: "sync-asset-pending", value: "r1:39" },
            ],
        }),
    });

    await syncPageWithImages(fixture);
    expect(routes(fixture).slice(0, 3)).toEqual([
        "GET /pages/42",
        "GET /image-gallery/39",
        "POST /image-gallery/39",
    ]);
});

test("uploads a new image when the ledger records two uploads of the file", async () => {
    const { fixture } = await changedImage();
    const nonce = "b".repeat(32);
    fixture.gallery.push({
        id: 40,
        name: `sync-${nonce}.png`,
        type: "gallery",
        uploaded_to: 42,
        url: "https://bookstack.example/second.png",
    });
    fixture.inventory.pages[0].tags.push({
        name: "sync-asset",
        value: `i1:40:${sha256("docs/img/setup.png")}:${"d".repeat(64)}:png:${nonce}`,
    });

    await syncPageWithImages(fixture);
    expect(routes(fixture)).toContain("POST /image-gallery");
    expect(routes(fixture)).not.toContain("POST /image-gallery/39");
    expect(routes(fixture)).not.toContain("POST /image-gallery/40");
});

test("keeps the newer ledger record over a stale intent for the same upload", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    const [record] = fixture.inventory.pages[0].tags
        .filter(({ name }) => name === "sync-asset")
        .map(({ value }) => value.split(":"));
    fixture.inventory.pages[0].tags.push({
        name: "sync-asset-pending",
        value: `u1:${record[2]}:${"e".repeat(64)}:png:${record[5]}`,
    });
    fixture.read.mockClear();

    await syncPageWithImages(fixture);
    expect(routes(fixture)).not.toContain("POST /image-gallery/39");
    expect(routes(fixture)).not.toContain("POST /image-gallery");
});

test("drops a replacement intent for an image that no longer exists", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    fixture.inventory.pages[0].tags.push({
        name: "sync-asset-pending",
        value: "r1:77",
    });
    fixture.read.mockClear();

    await syncPageWithImages(fixture);
    const [, , { body }] = fixture.read.mock.calls.at(-1);
    expect(body.tags).not.toContainEqual({
        name: "sync-asset-pending",
        value: "r1:77",
    });
});

test("fails when the gallery image of a pending upload cannot be linked", async () => {
    const fixture = await pageWithPendingUpload([50]);
    fixture.gallery.at(-1).url = "javascript:alert(1)";

    await expect(syncPageWithImages(fixture)).rejects.toThrow(
        "BookStack returned an ambiguous gallery upload for a pending image",
    );
});

test("records a pending upload as unused once the page no longer links it", async () => {
    const fixture = await pageWithPendingUpload([50]);
    fixture.page.markdown = "No image";

    const result = await syncPageWithImages(fixture);
    expect(result.unusedImages.map(({ id }) => id)).toEqual([50]);
});

test("does not resume an intent for older content of the file", async () => {
    const fixture = await pageWithPendingUpload([]);
    const changed = Buffer.concat([PNG, Buffer.from([0])]);
    await writeFile(join(workspace, "docs", "img", "setup.png"), changed);

    await syncPageWithImages(fixture);
    const [, , { body }] = fixture.read.mock.calls.at(-1);
    expect(body.tags).toContainEqual({
        name: "sync-asset",
        value: expect.stringContaining(`:${sha256(changed)}:png:`),
    });
});

test("writes an adopted page before uploading its images", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    fixture.inventory.pages.push({
        id: 42,
        name: "Guide",
        chapter_id: null,
        tags: [],
    });

    const result = await syncPageWithImages(fixture);
    expect(result.status).toBe("adopted");
    const [method, path, { body }] = fixture.read.mock.calls[0];
    expect([method, path]).toEqual(["PUT", "/pages/42"]);
    expect(body.markdown).toBe("![Setup](img/setup.png)");
});

test("plans no intent update in a dry run", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    const onOperation = vi.fn();

    await syncPageWithImages({
        ...fixture,
        dryRun: true,
        perform: createWriteController({ dryRun: true, onOperation }),
    });
    expect(
        onOperation.mock.calls
            .map(([{ status, kind }]) => `${status} ${kind}`)
            .filter((operation) => operation.endsWith(" page")),
    ).toEqual(["created page", "updated page"]);
});
