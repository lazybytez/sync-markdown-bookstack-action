import { expect, test } from "vitest";
import {
    imageName,
    imageRecords,
    isRecordedUpload,
    pendingImages,
} from "./image-ledger.js";

const record = {
    id: 39,
    key: "a".repeat(64),
    hash: "b".repeat(64),
    extension: "png",
    nonce: "f".repeat(32),
};
const upload = {
    id: 39,
    name: imageName(record),
    type: "gallery",
    uploaded_to: 42,
    url: "https://bookstack.example/uploads/setup.png",
};

test("accepts the recorded upload of the page", () => {
    expect(isRecordedUpload(upload, record, 42)).toBe(true);
});

test.each([
    ["a missing image", undefined],
    ["another ID", { ...upload, id: 40 }],
    ["another page", { ...upload, uploaded_to: 43 }],
    ["a drawing", { ...upload, type: "drawio" }],
    ["another name", { ...upload, name: "manual.png" }],
    [
        "a URL with another protocol",
        { ...upload, url: "ftp://bookstack.example/a.png" },
    ],
    ["a script URL", { ...upload, url: "javascript:alert(1)" }],
    [
        "a URL with a user name",
        { ...upload, url: "https://user@bookstack.example/a.png" },
    ],
    [
        "a URL with a password",
        { ...upload, url: "https://:secret@bookstack.example/a.png" },
    ],
    ["no URL", { ...upload, url: undefined }],
])("rejects %s", (_label, image) => {
    expect(isRecordedUpload(image, record, 42)).toBe(false);
});

test("drops a ledger record whose ID appears twice", () => {
    const tag = (hash) => ({
        name: "sync-asset",
        value: `i1:39:${"a".repeat(64)}:${hash}:png:${"f".repeat(32)}`,
    });

    expect(imageRecords([tag("b".repeat(64)), tag("c".repeat(64))]).size).toBe(
        0,
    );
});

test("ignores a replacement intent without a valid ID", () => {
    expect(
        pendingImages([
            { name: "sync-asset-pending", value: "r1:0" },
            { name: "sync-asset-pending", value: "r1:12" },
        ]),
    ).toEqual([{ replacementId: 12 }]);
});
