import { expect, test } from "vitest";
import { ASSET_TYPES } from "./asset-types.js";

const IMAGE = ASSET_TYPES.image;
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
