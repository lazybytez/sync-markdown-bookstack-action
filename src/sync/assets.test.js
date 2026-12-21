import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { syncPageWithAssets } from "./assets.js";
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
    const state = {};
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
        baseUrl: "https://bookstack.example",
        workspace,
        file: join(workspace, page.source),
    };
}

test("creates the page, uploads only parsed relative image destinations, and reuses unchanged uploads", async () => {
    const fixture = setup(
        "![Setup](img/setup.png)\n\n![Remote](https://example.com/p.png)\n\n`![Code](img/no.png)`",
    );
    await expect(syncPageWithAssets(fixture)).resolves.toMatchObject({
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
    await expect(syncPageWithAssets(fixture)).resolves.toMatchObject({
        id: 42,
        status: "skipped",
    });
    expect(fixture.read).not.toHaveBeenCalled();
});

test("handles reference images without rewriting plain links that share their definition", async () => {
    const fixture = setup(
        '![Setup][photo]\n\n[Open file][photo]\n\n[photo]: <img/setup.png> "Screenshot"',
    );
    await syncPageWithAssets(fixture);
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
        await expect(syncPageWithAssets(fixture)).rejects.toThrow(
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
    await expect(syncPageWithAssets(fixture)).rejects.toThrow(
        /contents.*image format/,
    );
    expect(fixture.read).not.toHaveBeenCalled();
});

test("dry run plans a page and image without sending either write", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    const onOperation = vi.fn();
    await expect(
        syncPageWithAssets({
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

    await expect(syncPageWithAssets(fixture)).rejects.toThrow(
        `Could not read image "${link}": ${message}`,
    );
    expect(fixture.read).not.toHaveBeenCalled();
});

test("rejects an image larger than BookStack accepts before reading it", async () => {
    const file = await open(join(workspace, "docs", "img", "big.png"), "w");
    await file.truncate(50_000 * 1024 + 1);
    await file.close();
    const fixture = setup("![Big](img/big.png)");

    await expect(syncPageWithAssets(fixture)).rejects.toThrow(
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

    const result = await syncPageWithAssets(fixture);
    expect(result.status).toBe("adopted");
    expect(fixture.list).not.toHaveBeenCalled();
    expect(uploads(fixture)).toHaveLength(1);
});

test("uploads again when the recorded upload no longer matches its gallery image", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithAssets(fixture);
    fixture.gallery[0].name = "renamed.png";

    await syncPageWithAssets(fixture);
    expect(uploads(fixture)).toHaveLength(2);
});

test("uploads an image linked twice once and rewrites both links", async () => {
    const fixture = setup("![One](img/setup.png)\n\n![Two](img/setup.png)");

    const result = await syncPageWithAssets(fixture);
    expect(uploads(fixture)).toHaveLength(1);
    expect(result.markdown).toBe(
        "![One](https://bookstack.example/setup.png)\n\n![Two](https://bookstack.example/setup.png)",
    );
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

    await expect(syncPageWithAssets(fixture)).rejects.toThrow(
        'BookStack did not return a valid image for "docs/img/setup.png"',
    );
});

test("plans one upload for an image linked twice in a dry run", async () => {
    const fixture = setup("![One](img/setup.png)\n\n![Two](img/setup.png)");
    const onOperation = vi.fn();

    await syncPageWithAssets({
        ...fixture,
        dryRun: true,
        perform: createWriteController({ dryRun: true, onOperation }),
    });
    expect(
        onOperation.mock.calls.filter(([{ kind }]) => kind === "image"),
    ).toHaveLength(1);
});

test("replaces changed bytes through the same owned gallery image ID", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithAssets(fixture);
    await writeFile(
        join(workspace, "docs", "img", "setup.png"),
        Buffer.concat([PNG, Buffer.from([0])]),
    );
    fixture.read.mockClear();

    await expect(syncPageWithAssets(fixture)).resolves.toMatchObject({
        status: "updated",
    });
    expect(
        fixture.read.mock.calls.map(([method, path]) => [method, path]),
    ).toEqual([
        ["GET", "/pages/42"],
        ["GET", "/image-gallery/39"],
        ["POST", "/image-gallery/39"],
        ["PUT", "/pages/42"],
    ]);
    expect(fixture.gallery).toHaveLength(1);
    fixture.read.mockClear();
    await expect(syncPageWithAssets(fixture)).resolves.toMatchObject({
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
    await syncPageWithAssets(fixture);
    expect(fixture.gallery[0]).toMatchObject({ id: 90, name: "setup.png" });
    expect(
        fixture.read.mock.calls.some(
            ([, path]) => path === "/image-gallery/90",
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
        "image ownership changed during sync",
    ],
    [
        "the gallery image moved to another page",
        (fixture) => ({
            "GET /image-gallery/39": () => ({
                ...fixture.gallery[0],
                uploaded_to: 7,
            }),
        }),
        "image changed during sync",
    ],
    [
        "BookStack returns the page with another ID",
        (fixture) => ({
            "GET /pages/42": () => ({ ...fixture.inventory.pages[0], id: 43 }),
        }),
        "image ownership changed during sync",
    ],
    [
        "the page now tracks another source",
        (fixture) => ({
            "GET /pages/42": () =>
                withTag(fixture, "sync-source", () => "docs/other.md"),
        }),
        "image ownership changed during sync",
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
        "image ownership changed during sync",
    ],
    [
        "the ledger records other content for the image",
        (fixture) => ({
            "GET /pages/42": () =>
                withTag(fixture, "sync-asset", (value) =>
                    value.split(":").with(3, "c".repeat(64)).join(":"),
                ),
        }),
        "image ownership changed during sync",
    ],
])("does not replace an image when %s", async (_label, overrides, message) => {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithAssets(fixture);
    await writeFile(
        join(workspace, "docs", "img", "setup.png"),
        Buffer.concat([PNG, Buffer.from([0])]),
    );
    overrideRequests(fixture, overrides(fixture));

    await expect(syncPageWithAssets(fixture)).rejects.toThrow(message);
    expect(
        fixture.read.mock.calls.some(
            ([method, path]) =>
                method === "POST" && path === "/image-gallery/39",
        ),
    ).toBe(false);
});

async function changedImage() {
    const fixture = setup("![Setup](img/setup.png)");
    await syncPageWithAssets(fixture);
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

    await expect(syncPageWithAssets(fixture)).rejects.toThrow(
        'BookStack did not return a valid image for "docs/img/setup.png"',
    );
});

test("keeps the upload URL when a dry run plans a replacement", async () => {
    const { fixture } = await changedImage();

    const result = await syncPageWithAssets({
        ...fixture,
        dryRun: true,
        perform: createWriteController({ dryRun: true }),
    });
    expect(result.markdown).toBe(
        "![Setup](https://bookstack.example/setup.png)",
    );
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

    await syncPageWithAssets(fixture);
    expect(routes(fixture)).toContain("POST /image-gallery");
    expect(routes(fixture)).not.toContain("POST /image-gallery/39");
    expect(routes(fixture)).not.toContain("POST /image-gallery/40");
});

test("writes an adopted page before uploading its images", async () => {
    const fixture = setup("![Setup](img/setup.png)");
    fixture.inventory.pages.push({
        id: 42,
        name: "Guide",
        chapter_id: null,
        tags: [],
    });

    const result = await syncPageWithAssets(fixture);
    expect(result.status).toBe("adopted");
    const [method, path, { body }] = fixture.read.mock.calls[0];
    expect([method, path]).toEqual(["PUT", "/pages/42"]);
    expect(body.markdown).toBe("![Setup](img/setup.png)");
});
