import { expect, test, vi } from "vitest";
import { resolveDestination } from "./destinations.js";

function client(responses) {
    return {
        request: vi.fn(async (_method, path) => responses[path]),
    };
}

test("keeps the IDs of a target named by ID without asking BookStack", async () => {
    const api = client({});

    await expect(resolveDestination(api, { bookId: 12 })).resolves.toEqual({
        bookId: 12,
    });
    expect(api.request).not.toHaveBeenCalled();
});

test("accepts only a book whose slug matches exactly", async () => {
    const api = client({
        "/books": {
            data: [
                { id: 3, slug: "handbook-old" },
                { id: 4, slug: "handbook" },
            ],
            total: 2,
        },
    });

    await expect(
        resolveDestination(api, { bookSlug: "handbook" }),
    ).resolves.toEqual({ bookId: 4 });
    expect(api.request).toHaveBeenCalledWith("GET", "/books", {
        query: { "filter[slug]": "handbook" },
    });
});

test("looks a chapter up within its book", async () => {
    const api = client({
        "/books": { data: [{ id: 4, slug: "handbook" }], total: 1 },
        "/chapters": { data: [{ id: 9, slug: "ops" }], total: 1 },
    });

    await expect(
        resolveDestination(api, { bookSlug: "handbook", chapterSlug: "ops" }),
    ).resolves.toEqual({ bookId: 4, chapterId: 9 });
    expect(api.request).toHaveBeenLastCalledWith("GET", "/chapters", {
        query: { "filter[slug]": "ops", "filter[book_id]": 4 },
    });
});

test("fails when two books have the slug", async () => {
    const api = client({
        "/books": {
            data: [
                { id: 3, slug: "handbook" },
                { id: 4, slug: "handbook" },
            ],
            total: 2,
        },
    });

    await expect(
        resolveDestination(api, { bookSlug: "handbook" }),
    ).rejects.toThrow(
        'BookStack has several entries for the book with the slug "handbook"',
    );
});
