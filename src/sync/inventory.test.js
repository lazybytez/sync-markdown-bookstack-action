import { expect, test, vi } from "vitest";
import { findTrackedContent, loadBookInventory } from "./inventory.js";

const trackedTags = [
    { name: "sync-source", value: "docs/guide.md" },
    { name: "sync-repo", value: "org/repo" },
];

test("paginates BookStack search by page with the sync-source query", async () => {
    const data = Array.from({ length: 100 }, (_, id) => ({ id }));
    const request = vi
        .fn()
        .mockResolvedValueOnce({ data, total: 101 })
        .mockResolvedValueOnce({ data: [{ id: 100 }], total: 101 });

    await expect(findTrackedContent({ request })).resolves.toHaveLength(101);
    expect(request.mock.calls).toEqual([
        [
            "GET",
            "/search",
            { query: { query: "[sync-source]", count: 100, page: 1 } },
        ],
        [
            "GET",
            "/search",
            { query: { query: "[sync-source]", count: 100, page: 2 } },
        ],
    ]);
});

test("stops searching when a page of results is empty", async () => {
    const request = vi
        .fn()
        .mockResolvedValueOnce({ data: [{ id: 1 }], total: 5 })
        .mockResolvedValueOnce({ data: [], total: 5 });

    await expect(findTrackedContent({ request })).resolves.toEqual([{ id: 1 }]);
    expect(request).toHaveBeenCalledTimes(2);
});

test.each([
    ["data that is not a list", { data: {}, total: 1 }],
    ["a missing total", { data: [] }],
    ["a negative total", { data: [], total: -1 }],
    ["a total that is not a number", { data: [], total: "5" }],
])("rejects a search response with %s", async (_label, response) => {
    const request = vi.fn().mockResolvedValue(response);

    await expect(findTrackedContent({ request })).rejects.toThrow(
        "Invalid BookStack tracking search response",
    );
});

test("joins tracked search results to the book inventory", async () => {
    const request = vi.fn().mockResolvedValue({
        contents: [
            { id: 2, type: "page", name: "Read me" },
            {
                id: 9,
                type: "chapter",
                name: "Ops",
                pages: [{ id: 8, name: "Guide" }],
            },
        ],
    });

    const inventory = await loadBookInventory({ request }, 12, [
        { id: 8, type: "page", book_id: 12, tags: trackedTags },
        { id: 2, type: "page", book_id: 14, tags: trackedTags },
        { id: 9, type: "book", book_id: 12, tags: trackedTags },
    ]);
    expect(request).toHaveBeenCalledWith("GET", "/books/12");
    expect(inventory).toEqual({
        bookId: 12,
        pages: [
            { id: 2, type: "page", name: "Read me", chapter_id: null },
            { id: 8, name: "Guide", chapter_id: 9, tags: trackedTags },
        ],
        chapters: [
            {
                id: 9,
                type: "chapter",
                name: "Ops",
                pages: [{ id: 8, name: "Guide" }],
            },
        ],
    });
});

test.each([
    ["no contents list", {}, "Invalid BookStack contents for book 12"],
    [
        "a chapter without pages",
        { contents: [{ id: 9, type: "chapter", name: "Ops" }] },
        "Invalid BookStack contents for chapter 9",
    ],
])("rejects book contents with %s", async (_label, book, message) => {
    const request = vi.fn().mockResolvedValue(book);

    await expect(loadBookInventory({ request }, 12, [])).rejects.toThrow(
        message,
    );
});
