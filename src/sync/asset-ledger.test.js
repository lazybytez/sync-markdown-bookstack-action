import { expect, test } from "vitest";
import { assetRecords, assetTag, newAssetIntent } from "./asset-ledger.js";

const KEY = "a".repeat(64);
const HASH = "b".repeat(64);
const NONCE = "f".repeat(32);

test.each([["image", "png", `i1:39:${KEY}:${HASH}:png:${NONCE}`]])(
    "writes and reads the %s record with extension %j",
    (kind, extension, value) => {
        const record = {
            kind,
            id: 39,
            key: KEY,
            hash: HASH,
            extension,
            nonce: NONCE,
        };

        expect(assetTag(record)).toEqual({ name: "sync-asset", value });
        expect(assetRecords(kind, [assetTag(record)])).toEqual(
            new Map([[39, record]]),
        );
    },
);

test("keeps every record within the length of a BookStack tag value", () => {
    const record = {
        kind: "image",
        id: Number.MAX_SAFE_INTEGER,
        key: KEY,
        hash: HASH,
        extension: "jpeg",
        nonce: NONCE,
    };

    expect(assetTag(record).value.length).toBeLessThanOrEqual(191);
});

test.each([
    [
        "an unsupported image extension",
        "image",
        `i1:39:${KEY}:${HASH}:svg:${NONCE}`,
    ],
    ["an ID of zero", "image", `i1:0:${KEY}:${HASH}:png:${NONCE}`],
    ["a missing nonce", "image", `i1:39:${KEY}:${HASH}:png`],
    ["another tag name", "image", `i1:39:${KEY}:${HASH}:png:${NONCE}`, "notes"],
])("ignores a record with %s", (_label, kind, value, name = "sync-asset") => {
    expect(assetRecords(kind, [{ name, value }]).size).toBe(0);
});

test("drops a record whose ID appears twice", () => {
    const tag = (hash) => ({
        name: "sync-asset",
        value: `i1:39:${KEY}:${hash}:png:${NONCE}`,
    });

    expect(assetRecords("image", [tag(HASH), tag("c".repeat(64))]).size).toBe(
        0,
    );
});

test("gives every new upload its own nonce", () => {
    const asset = { kind: "image", key: KEY, hash: HASH, extension: "png" };
    const first = newAssetIntent(asset);

    expect(first).toEqual({
        ...asset,
        nonce: expect.stringMatching(/^[a-f0-9]{32}$/),
    });
    expect(newAssetIntent(asset).nonce).not.toBe(first.nonce);
});
