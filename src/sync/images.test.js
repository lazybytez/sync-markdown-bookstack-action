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
            return { id: 42 };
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
        ["POST", "/image-gallery"],
        ["PUT", "/pages/42"],
    ]);
    const { markdown, tags } = fixture.read.mock.calls[2][2].body;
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
    expect(fixture.read.mock.calls[2][2].body.markdown).toContain(
        '![Setup](https://bookstack.example/setup.png "Screenshot")',
    );
    expect(fixture.read.mock.calls[2][2].body.markdown).toContain(
        "[Open file][photo]",
    );
    expect(fixture.read.mock.calls[2][2].body.markdown).toContain(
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
    expect(fixture.read.mock.calls).toEqual([
        ["GET", "/pages/42"],
        ["GET", "/image-gallery/39"],
        ["DELETE", "/image-gallery/39"],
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

test("uploads a changed image again and reports the old upload as unused", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithImages(fixture);
    await writeFile(
        join(workspace, "docs", "img", "setup.png"),
        Buffer.concat([PNG, Buffer.from("changed")]),
    );

    const result = await syncPageWithImages(fixture);
    expect(uploads(fixture)).toHaveLength(2);
    expect(result.markdown).toBe(
        "![Setup](https://bookstack.example/setup1.png)",
    );
    expect(result.unusedImages.map(({ id }) => id)).toEqual([39]);
});

test("does not trust an upload ledger on a page it adopts", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    const key = sha256("docs/img/setup.png");
    fixture.inventory.pages.push({
        id: 42,
        name: "Guide",
        chapter_id: null,
        tags: [{ name: "sync-asset", value: `i1:7:${key}:${sha256(PNG)}:png` }],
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
                              value: tag.value.replace(
                                  /:[a-f0-9]{64}:png$/,
                                  `:${"c".repeat(64)}:png`,
                              ),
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
