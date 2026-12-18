import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { selectTargetFiles } from "../config/target-files.js";
import { loadTargets } from "../config/targets.js";
import {
    createChapter,
    planTargetLayout,
    readChapterMetadata,
} from "./chapters.js";

let cwd;
beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "bookstack-chapters-"));
});
afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
});

test("groups deep files under first-level chapters and excludes nested targets", async () => {
    const root = join(cwd, "index.md");
    const guide = join(cwd, "guides", "intro.md");
    const operation = join(cwd, "02-operations", "deep", "deploy.md");
    const decision = join(cwd, "decisions", "001.md");
    for (const file of [root, guide, operation, decision]) {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, "# Page\n");
    }
    await mkdir(join(cwd, "empty"));
    const [target] = await selectTargetFiles(
        await loadTargets({
            cwd,
            config: `targets:
  - path: .
    book-id: 12
  - path: decisions
    book-id: 34
`,
        }),
    );

    await expect(planTargetLayout(target)).resolves.toEqual({
        files: [root],
        chapters: [
            { directory: join(cwd, "02-operations"), files: [operation] },
            { directory: join(cwd, "guides"), files: [guide] },
        ],
    });
});

test("orders chapters by directory name regardless of case", async () => {
    const names = ["alpha", "Beta", "gamma"];
    for (const name of names) {
        await mkdir(join(cwd, name));
    }
    const files = names.map((name) => join(cwd, name, "page.md"));

    const { chapters } = await planTargetLayout({ path: cwd, files });
    expect(chapters.map(({ directory }) => directory)).toEqual(
        names.map((name) => join(cwd, name)),
    );
});

test("does not plan chapters for directories without selected pages", async () => {
    await mkdir(join(cwd, "images"));
    await writeFile(join(cwd, "images", "diagram.png"), "");
    await writeFile(join(cwd, "images", "chapter.yaml"), "name: Images\n");
    const target = { path: cwd, bookId: 12, files: [] };

    await expect(planTargetLayout(target)).resolves.toEqual({
        files: [],
        chapters: [],
    });
});

test("chapter and single-file book targets use one flat file list", async () => {
    const file = join(cwd, "index.md");
    await writeFile(file, "Hello");
    await expect(
        planTargetLayout({ path: cwd, chapterId: 2, files: [file] }),
    ).resolves.toEqual({ files: [file], chapters: [] });
    await expect(
        planTargetLayout({ path: file, bookId: 2, files: [file] }),
    ).resolves.toEqual({ files: [file], chapters: [] });
});

test("derives chapter defaults and lets chapter.yaml override them", async () => {
    const directory = join(cwd, "02-operations");
    await mkdir(directory);
    await expect(readChapterMetadata(directory)).resolves.toEqual({
        name: "Operations",
        priority: 2,
        description: "",
        tags: [],
    });
    await writeFile(
        join(directory, "chapter.yaml"),
        "name: Deployment\npriority: 9\ndescription: Runbooks\ntags: [internal]\n",
    );
    await expect(readChapterMetadata(directory)).resolves.toEqual({
        name: "Deployment",
        priority: 9,
        description: "Runbooks",
        tags: [{ name: "internal", value: "" }],
    });
});

test("reports unknown chapter keys with the metadata file", async () => {
    await writeFile(join(cwd, "chapter.yaml"), "titel: Bad\n");
    await expect(readChapterMetadata(cwd)).rejects.toThrow(
        /chapter\.yaml.*unknown key "titel"/,
    );
});

test.each([
    [
        "a description that is not text",
        "description: [a]",
        "description must be a string",
    ],
    ["invalid YAML", "name: [", "invalid YAML"],
])("reports %s in chapter.yaml", async (_label, yaml, message) => {
    await writeFile(join(cwd, "chapter.yaml"), yaml);
    await expect(readChapterMetadata(cwd)).rejects.toThrow(
        `${join(cwd, "chapter.yaml")}: ${message}`,
    );
});

test("rejects chapter.yaml that links outside the chapter directory", async () => {
    const chapter = join(cwd, "guides");
    await mkdir(chapter);
    await writeFile(join(cwd, "shared.yaml"), "name: Shared\n");
    await symlink(join(cwd, "shared.yaml"), join(chapter, "chapter.yaml"));

    await expect(readChapterMetadata(chapter)).rejects.toThrow(
        "chapter metadata must be a regular file inside the chapter directory",
    );
});

test("reports a chapter.yaml that cannot be resolved", async () => {
    await symlink(join(cwd, "chapter.yaml"), join(cwd, "chapter.yaml"));

    await expect(readChapterMetadata(cwd)).rejects.toThrow("ELOOP");
});

test("rejects a directory named chapter.yaml", async () => {
    await mkdir(join(cwd, "chapter.yaml"));

    await expect(readChapterMetadata(cwd)).rejects.toThrow(
        "chapter metadata must be a regular file inside the chapter directory",
    );
});

test("reads chapter.yaml that links to a file inside the chapter directory", async () => {
    await writeFile(join(cwd, "meta.yaml"), "name: Linked\n");
    await symlink(join(cwd, "meta.yaml"), join(cwd, "chapter.yaml"));

    await expect(readChapterMetadata(cwd)).resolves.toMatchObject({
        name: "Linked",
    });
});

test("creates a chapter in the given book", async () => {
    const request = vi.fn(async () => ({ id: 8 }));
    const metadata = {
        name: "Ops",
        description: "Runbooks",
        priority: 3,
        tags: [],
    };

    await expect(createChapter({ request }, 12, metadata)).resolves.toEqual({
        id: 8,
    });
    expect(request).toHaveBeenCalledWith("POST", "/chapters", {
        body: { ...metadata, book_id: 12 },
    });
});
