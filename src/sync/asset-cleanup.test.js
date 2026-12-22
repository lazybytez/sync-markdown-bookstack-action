import { expect, test, vi } from "vitest";
import { deleteUnusedAssets } from "./asset-cleanup.js";
import { assetTag } from "./asset-ledger.js";
import { createWriteController } from "./writes.js";

const NONCE = "f".repeat(32);
const image = {
    kind: "image",
    id: 39,
    key: "a".repeat(64),
    hash: "b".repeat(64),
    extension: "png",
    nonce: NONCE,
};
const attachment = { ...image, kind: "attachment", id: 1, extension: "pdf" };
const tracking = [
    { name: "sync-source", value: "docs/guide.md" },
    { name: "sync-hash", value: "hash" },
    { name: "sync-repo", value: "org/repo" },
];

function setup({ page = {}, records = [image] } = {}) {
    const current = {
        id: 42,
        markdown: "No upload",
        html: "<p>No upload</p>",
        tags: [...tracking, ...records.map(assetTag)],
        ...page,
    };
    const gallery = {
        id: 39,
        name: `sync-${NONCE}.png`,
        type: "gallery",
        uploaded_to: 42,
        url: "https://bookstack.example/uploads/sync.png",
        thumbs: { gallery: "https://bookstack.example/uploads/thumb.png" },
    };
    const file = {
        id: 1,
        name: "spec.pdf",
        extension: "pdf",
        uploaded_to: 42,
        external: false,
    };
    const request = vi.fn(async (method, path) => {
        if (method === "GET" && path === "/pages/42") {
            return current;
        }
        if (method === "GET" && path === "/image-gallery/39") {
            return gallery;
        }
        return undefined;
    });
    const list = vi.fn(async () => [file]);
    return {
        options: {
            client: { request, list },
            baseUrl: "https://bookstack.example",
            pageId: 42,
            source: "docs/guide.md",
            unusedAssets: records,
            repoTag: "org/repo",
            perform: createWriteController(),
            dryRun: false,
            markdown: "No upload",
        },
        request,
    };
}

function writes(request) {
    return request.mock.calls
        .filter(([method]) => method !== "GET")
        .map(([method, path, options]) => [method, path, options?.body]);
}

test("deletes an unused upload and removes its record from the page", async () => {
    const { options, request } = setup();

    await deleteUnusedAssets(options);
    expect(writes(request)).toEqual([
        ["DELETE", "/image-gallery/39", undefined],
        ["PUT", "/pages/42", { tags: tracking }],
    ]);
});

test("deletes an attachment whose URL only starts the URL of another one", async () => {
    const { options, request } = setup({
        records: [attachment],
        page: {
            html: '<a href="https://bookstack.example/attachments/12">x</a>',
        },
    });

    await deleteUnusedAssets(options);
    expect(writes(request)[0]).toEqual(["DELETE", "/attachments/1", undefined]);
});

test.each([
    [
        "the page shows a thumbnail of the image",
        { html: '<img src="https://bookstack.example/uploads/thumb.png">' },
        [image],
    ],
    [
        "another repository tracks the page now",
        {
            tags: [
                ...tracking.slice(0, 2),
                { name: "sync-repo", value: "x/y" },
            ],
        },
        [image],
    ],
    [
        "the page records another version of the upload",
        { tags: [...tracking, assetTag({ ...image, hash: "c".repeat(64) })] },
        [image],
    ],
    [
        "the upload is a hand upload without a record",
        { tags: tracking },
        [image],
    ],
])("keeps the upload when %s", async (_label, page, records) => {
    const { options, request } = setup({ page, records });

    await deleteUnusedAssets({ ...options, unusedAssets: records });
    expect(writes(request)).toEqual([]);
});

test("checks the planned Markdown and writes nothing in a dry run", async () => {
    const { options, request } = setup();
    const onOperation = vi.fn();

    await deleteUnusedAssets({
        ...options,
        dryRun: true,
        perform: createWriteController({ dryRun: true, onOperation }),
    });
    expect(writes(request)).toEqual([]);
    expect(onOperation).toHaveBeenCalledWith(
        expect.objectContaining({ status: "deleted", kind: "image", id: 39 }),
    );
});
