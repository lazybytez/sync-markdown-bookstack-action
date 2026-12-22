import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { ASSET_TYPES } from "./asset-types.js";

const IMAGE = ASSET_TYPES.image;
const ATTACHMENT = ASSET_TYPES.attachment;
const record = {
    id: 39,
    key: "a".repeat(64),
    hash: "b".repeat(64),
    extension: "png",
    nonce: "f".repeat(32),
};
const image = {
    id: 39,
    name: `sync-${"f".repeat(32)}.png`,
    type: "gallery",
    uploaded_to: 42,
    url: "https://bookstack.example/uploads/setup.png",
};
const attachment = {
    id: 39,
    name: "setup.pdf",
    extension: "pdf",
    uploaded_to: 42,
    external: false,
};

function isRecordedImage(item) {
    return IMAGE.matches(item, record, 42) && IMAGE.isUsable(item);
}

test("accepts the recorded image of the page", () => {
    expect(isRecordedImage(image)).toBe(true);
});

test.each([
    ["a missing image", undefined],
    ["another ID", { ...image, id: 40 }],
    ["another page", { ...image, uploaded_to: 43 }],
    ["a drawing", { ...image, type: "drawio" }],
    ["another name", { ...image, name: "manual.png" }],
    [
        "a URL with another protocol",
        { ...image, url: "ftp://bookstack.example/a.png" },
    ],
    ["a script URL", { ...image, url: "javascript:alert(1)" }],
    [
        "a URL with a user name",
        { ...image, url: "https://user@bookstack.example/a.png" },
    ],
    [
        "a URL with a password",
        { ...image, url: "https://:secret@bookstack.example/a.png" },
    ],
    ["no URL", { ...image, url: undefined }],
])("rejects %s as the recorded image", (_label, item) => {
    expect(isRecordedImage(item)).toBe(false);
});

test("accepts the recorded attachment of the page", () => {
    expect(
        ATTACHMENT.matches(attachment, { ...record, extension: "pdf" }, 42),
    ).toBe(true);
});

test.each([
    ["a missing attachment", undefined],
    ["another ID", { ...attachment, id: 40 }],
    ["another page", { ...attachment, uploaded_to: 43 }],
    ["a link attachment", { ...attachment, external: true }],
    ["another extension", { ...attachment, extension: "txt" }],
])("rejects %s as the recorded attachment", (_label, item) => {
    expect(ATTACHMENT.matches(item, { ...record, extension: "pdf" }, 42)).toBe(
        false,
    );
});

test("links an attachment through its BookStack URL", () => {
    expect(ATTACHMENT.urlOf(attachment, "https://bookstack.example")).toBe(
        "https://bookstack.example/attachments/39",
    );
});

test("finds a pending attachment by its content", async () => {
    const bytes = Buffer.from("PDF content");
    const hash = createHash("sha256").update(bytes).digest("hex");
    const other = { ...attachment, id: 40 };
    const request = vi.fn(async (_method, path) => ({
        content: (path.endsWith("/39") ? bytes : Buffer.from("other")).toString(
            "base64",
        ),
    }));
    const intent = { ...record, extension: "pdf", hash };

    await expect(
        ATTACHMENT.findPending({ request }, [attachment, other], intent, 42),
    ).resolves.toBe(attachment);
});

test("takes any of several pending attachments with the same content", async () => {
    const bytes = Buffer.from("License");
    const hash = createHash("sha256").update(bytes).digest("hex");
    const request = vi.fn(async () => ({ content: bytes.toString("base64") }));
    const copy = { ...attachment, id: 40 };

    await expect(
        ATTACHMENT.findPending(
            { request },
            [attachment, copy],
            { ...record, extension: "pdf", hash },
            42,
        ),
    ).resolves.toBe(attachment);
});
