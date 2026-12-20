import { expect, test } from "vitest";
import {
    checkTrackingInputs,
    ownsTracking,
    readTracking,
    trackedTags,
} from "./tracking.js";

const item = { source: "docs/guide.md", tags: [{ name: "team", value: "a" }] };

test("reads tracking tags regardless of the case of their names", () => {
    expect(
        readTracking({
            tags: [
                { name: "Sync-Source", value: "docs/guide.md" },
                { name: "SYNC-HASH", value: "abc" },
                { name: "sync-repo", value: "org/repo" },
                { name: "sync-id", value: "guide" },
                { name: "team", value: "a" },
            ],
        }),
    ).toEqual({
        source: "docs/guide.md",
        hash: "abc",
        repo: "org/repo",
        id: "guide",
    });
    expect(readTracking({})).toEqual({});
});

test("marks tracking with a repeated field as ambiguous", () => {
    expect(
        readTracking({
            tags: [
                { name: "sync-source", value: "a.md" },
                { name: "Sync-Source", value: "b.md" },
            ],
        }),
    ).toMatchObject({ ambiguous: true });
});

test.each([
    ["this repository", { repo: "org/repo" }, "org/repo", true],
    ["another repository", { repo: "org/other" }, "org/repo", false],
    ["no repository with repo tags off", {}, false, true],
    ["a repository with repo tags off", { repo: "org/repo" }, false, false],
    ["no repository with repo tags on", {}, "org/repo", false],
    [
        "this repository but ambiguous",
        { repo: "org/repo", ambiguous: true },
        "org/repo",
        false,
    ],
])(
    "ownership of complete tracking by %s is %s",
    (_label, extra, repoTag, owned) => {
        const tracking = { source: "a.md", hash: "abc", ...extra };
        expect(ownsTracking(tracking, repoTag)).toBe(owned);
    },
);

test.each([
    ["source", { hash: "abc", repo: "org/repo" }],
    ["hash", { source: "a.md", repo: "org/repo" }],
])("does not own tracking without a %s", (_label, tracking) => {
    expect(ownsTracking(tracking, "org/repo")).toBe(false);
});

test("appends the tracking tags to the user's tags", () => {
    expect(
        trackedTags(
            { ...item, id: "guide" },
            { markdown: "Hello" },
            "org/repo",
        ),
    ).toEqual([
        { name: "team", value: "a" },
        { name: "sync-source", value: "docs/guide.md" },
        { name: "sync-hash", value: expect.stringMatching(/^[0-9a-f]{64}$/) },
        { name: "sync-repo", value: "org/repo" },
        { name: "sync-id", value: "guide" },
    ]);
    expect(trackedTags(item, {}, false).map(({ name }) => name)).toEqual([
        "team",
        "sync-source",
        "sync-hash",
    ]);
});

test("changes the hash with the content", () => {
    const hash = (content) =>
        trackedTags(item, content, "org/repo").find(
            ({ name }) => name === "sync-hash",
        ).value;
    expect(hash({ markdown: "Hello" })).toBe(hash({ markdown: "Hello" }));
    expect(hash({ markdown: "Hello" })).not.toBe(hash({ markdown: "Hello!" }));
});

test.each([
    [
        "a tracking tag name in another case",
        { ...item, tags: [{ name: "Sync-Hash", value: "x" }] },
        /^Tags named .*sync-hash.* are reserved$/,
    ],
    [
        "a source with surrounding whitespace",
        { ...item, source: " docs/guide.md" },
        "A sync source cannot begin or end with whitespace",
    ],
])("rejects %s", (_label, input, message) => {
    expect(() => trackedTags(input, {}, "org/repo")).toThrow(message);
});

test.each([
    [
        "a source",
        { source: `docs/${"a".repeat(187)}`, tags: [] },
        "A sync source can have at most 191 characters",
    ],
    [
        "a page id",
        { source: "docs/a.md", id: "i".repeat(192), tags: [] },
        "A page id can have at most 191 characters",
    ],
])("rejects %s that BookStack would cut", (_label, item, message) => {
    expect(() => checkTrackingInputs(item)).toThrow(message);
    expect(() =>
        checkTrackingInputs({
            ...item,
            source: item.source.slice(0, 191),
            id: item.id?.slice(0, 191),
        }),
    ).not.toThrow();
});
