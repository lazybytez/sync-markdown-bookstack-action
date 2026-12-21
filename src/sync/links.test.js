import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createLinkIndex, repositoryLocation } from "./links.js";

const github = {
    GITHUB_SERVER_URL: "https://github.com/",
    GITHUB_REPOSITORY: "org/repo",
    GITHUB_SHA: "abc123",
};
const location = {
    serverUrl: "https://github.com",
    repository: "org/repo",
    ref: "main",
};

let workspace;

beforeEach(async () => {
    workspace = await realpath(
        await mkdtemp(join(tmpdir(), "bookstack-links-")),
    );
    await mkdir(join(workspace, "docs"));
    await mkdir(join(workspace, ".git"));
    await writeFile(join(workspace, ".git", "config"), "[core]");
    await writeFile(join(workspace, "docs", "setup.pdf"), "PDF");
    await writeFile(join(workspace, "docs", "notes.txt"), "Notes");
    await writeFile(join(workspace, "docs", "guide.md"), "# Guide");
    await writeFile(join(workspace, "docs", "other.md"), "# Other");
});

afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
});

function setup(markdown, { inventory, request = vi.fn(), dryRun } = {}) {
    const page = {
        source: "docs/guide.md",
        path: join(workspace, "docs", "guide.md"),
        markdown,
        headings: [],
    };
    const other = {
        source: "docs/other.md",
        path: join(workspace, "docs", "other.md"),
        markdown: "",
        headings: [],
    };
    const run = {
        pages: new Map([
            [page.path, page],
            [other.path, other],
        ]),
        syncablePages: () => [page, other],
        target: { chapterId: 5 },
        inventory,
        warn: vi.fn(),
    };
    const links = createLinkIndex({
        client: { request },
        baseUrl: "https://bookstack.example",
        workspace,
        repoTag: "org/repo",
        location,
        attachments: ["**/*.pdf"],
        dryRun,
        runs: [run],
    });
    return { links, page, other, run, request };
}

function tracked(id, source) {
    return {
        id,
        name: source,
        tags: [
            { name: "sync-source", value: source },
            { name: "sync-repo", value: "org/repo" },
        ],
    };
}

test.each([
    ["the branch of a push", { GITHUB_REF_TYPE: "branch" }, "main"],
    ["the tag of a release", { GITHUB_REF_TYPE: "tag" }, "main"],
    [
        "the base branch of a pull request",
        {
            GITHUB_REF_TYPE: "branch",
            GITHUB_REF_NAME: "7/merge",
            GITHUB_BASE_REF: "main",
        },
        "main",
    ],
    ["the commit of any other run", { GITHUB_REF_TYPE: "" }, "abc123"],
    [
        "the commit without a ref name",
        { GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "" },
        "abc123",
    ],
])("links repository files at %s", (_label, env, ref) => {
    expect(
        repositoryLocation({ ...github, GITHUB_REF_NAME: "main", ...env }),
    ).toEqual({
        serverUrl: "https://github.com",
        repository: "org/repo",
        ref,
    });
});

test("has no location outside GitHub Actions", () => {
    expect(repositoryLocation({})).toBeUndefined();
});

test("leaves links to attachment files to the upload and sends others to GitHub", async () => {
    const { links, page, run } = setup("[setup](setup.pdf) [notes](notes.txt)");

    await expect(links.rewrite(page, run)).resolves.toBe(
        "[setup](setup.pdf) [notes](https://github.com/org/repo/blob/main/docs/notes.txt)",
    );
});

test("links the repository root as a directory on GitHub", async () => {
    const { links, page, run } = setup("[home](../)");

    await expect(links.rewrite(page, run)).resolves.toBe(
        "[home](https://github.com/org/repo/tree/main/)",
    );
});

test.each([
    ["a missing file", "[gone](gone.md)"],
    ["Git metadata", "[config](../.git/config)"],
])(
    "keeps a link to %s and warns once when reporting",
    async (_label, markdown) => {
        const { links, page, run } = setup(`${markdown} ${markdown}`);

        await expect(links.rewrite(page, run)).resolves.toBe(
            `${markdown} ${markdown}`,
        );
        expect(run.warn).not.toHaveBeenCalled();

        await links.rewrite(page, run, { report: true });
        await links.rewrite(page, run, { report: true });
        expect(run.warn).toHaveBeenCalledTimes(1);
    },
);

test("links a tracked page by its permalink", async () => {
    const inventory = { pages: [tracked(7, "docs/other.md")], chapters: [] };
    const { links, page, run } = setup("[other](other.md)", { inventory });

    await expect(links.rewrite(page, run)).resolves.toBe(
        "[other](https://bookstack.example/link/7)",
    );
});

test("links a page with ambiguous tracking on GitHub", async () => {
    const inventory = {
        pages: [tracked(7, "docs/other.md"), tracked(8, "docs/other.md")],
        chapters: [],
    };
    const { links, page, run } = setup("[other](other.md)", { inventory });

    await expect(links.rewrite(page, run)).resolves.toBe(
        "[other](https://github.com/org/repo/blob/main/docs/other.md)",
    );
});

test("links a page by the ID noted after its sync", async () => {
    const inventory = { pages: [], chapters: [] };
    const { links, page, other, run } = setup("[other](other.md)", {
        inventory,
    });

    await expect(links.rewrite(page, run)).resolves.toContain("github.com");
    links.notePage(other.path, { id: 9 }, true);
    await expect(links.rewrite(page, run)).resolves.toBe(
        "[other](https://bookstack.example/link/9)",
    );
});

test("reads the HTML of a linked page again only after it was written", async () => {
    const inventory = { pages: [tracked(7, "docs/other.md")], chapters: [] };
    const request = vi.fn(async () => ({ html: "" }));
    const { links, page, other, run } = setup(
        "[a](other.md#intro) [b](other.md#intro)",
        {
            inventory,
            request,
        },
    );

    await links.rewrite(page, run);
    await links.rewrite(page, run);
    expect(request).toHaveBeenCalledTimes(1);

    links.notePage(other.path, { id: 7 }, false);
    await links.rewrite(page, run);
    expect(request).toHaveBeenCalledTimes(1);

    links.notePage(other.path, { id: 7 }, true);
    await links.rewrite(page, run);
    expect(request).toHaveBeenCalledTimes(2);
});

test.each([
    ["does not warn about a heading that BookStack lacks", true, "new", 0],
    ["warns about a heading that the file lacks", true, "missing", 1],
    ["warns about a heading that BookStack lacks", false, "new", 1],
])("%s when dry run is %s", async (_label, dryRun, fragment, warnings) => {
    const inventory = { pages: [tracked(7, "docs/other.md")], chapters: [] };
    const { links, page, other, run } = setup(`[new](other.md#${fragment})`, {
        inventory,
        request: vi.fn(async () => ({ html: "<h2>Old</h2>" })),
        dryRun,
    });
    other.headings = [{ slug: "new", text: "New", removed: false }];

    await links.rewrite(page, run, { report: true });

    expect(run.warn).toHaveBeenCalledTimes(warnings);
});
