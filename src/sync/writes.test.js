import { expect, test, vi } from "vitest";
import { syncChapter, syncPage } from "./content-sync.js";
import { createWriteController } from "./writes.js";

const operation = {
    status: "updated",
    kind: "page",
    source: "docs/guide.md",
    name: "Guide",
    id: 7,
};

test("performs the write and records the operation", async () => {
    const onOperation = vi.fn();
    const write = vi.fn(async () => ({ id: 7 }));

    await expect(
        createWriteController({ onOperation })(operation, write),
    ).resolves.toEqual({ id: 7 });
    expect(write).toHaveBeenCalledOnce();
    expect(onOperation).toHaveBeenCalledWith(operation);
});

test("does not record an operation whose write failed", async () => {
    const onOperation = vi.fn();

    await expect(
        createWriteController({ onOperation })(operation, async () => {
            throw new Error("Denied");
        }),
    ).rejects.toThrow("Denied");
    expect(onOperation).not.toHaveBeenCalled();
});

test("records without writing in a dry run", async () => {
    const onOperation = vi.fn();
    const write = vi.fn();

    await expect(
        createWriteController({ dryRun: true, onOperation })(operation, write),
    ).resolves.toEqual({ id: 7 });
    expect(write).not.toHaveBeenCalled();
    expect(onOperation).toHaveBeenCalledWith(operation);
});

test("gives a planned chapter an ID that its pages can be placed in", async () => {
    const request = vi.fn();
    const inventory = { bookId: 1, pages: [], chapters: [] };
    const onOperation = vi.fn();
    const options = {
        client: { request },
        inventory,
        repoTag: "org/repo",
        perform: createWriteController({ dryRun: true, onOperation }),
    };

    const chapter = await syncChapter({
        ...options,
        chapter: {
            source: "docs/new",
            name: "New",
            priority: 1,
            description: "",
            tags: [],
        },
    });
    await syncPage({
        ...options,
        chapterId: chapter.id,
        page: {
            source: "docs/new/page.md",
            name: "Page",
            priority: 0,
            markdown: "Text",
            tags: [],
        },
    });
    expect(chapter.id).toBe("planned:docs/new");
    expect(request).not.toHaveBeenCalled();
    expect(
        onOperation.mock.calls.map(([{ status, kind }]) => [status, kind]),
    ).toEqual([
        ["created", "chapter"],
        ["created", "page"],
    ]);
});
