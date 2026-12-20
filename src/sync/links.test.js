import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createLinkIndex, repositoryLocation } from "./links.js";

const github = {
    GITHUB_SERVER_URL: "https://github.com/",
    GITHUB_REPOSITORY: "org/repo",
    GITHUB_SHA: "abc123",
};

test.each([
    ["the branch of a push", { GITHUB_REF_TYPE: "branch" }, "main"],
    ["the tag of a release", { GITHUB_REF_TYPE: "tag" }, "main"],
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
    const workspace = await realpath(
        await mkdtemp(join(tmpdir(), "bookstack-links-")),
    );
    try {
        await mkdir(join(workspace, "docs"));
        await writeFile(join(workspace, "docs", "setup.pdf"), "PDF");
        await writeFile(join(workspace, "docs", "notes.txt"), "Notes");
        const page = {
            source: "docs/guide.md",
            path: join(workspace, "docs", "guide.md"),
            markdown: "[setup](setup.pdf) [notes](notes.txt)",
            headings: [],
        };
        const run = {
            pages: new Map([[page.path, page]]),
            syncablePages: () => [page],
            target: { chapterId: 5 },
            warn: vi.fn(),
        };
        const links = createLinkIndex({
            client: { request: vi.fn() },
            baseUrl: "https://bookstack.example",
            workspace,
            repoTag: "org/repo",
            location: {
                serverUrl: "https://github.com",
                repository: "org/repo",
                ref: "main",
            },
            attachments: ["**/*.pdf"],
            runs: [run],
        });

        await expect(links.rewrite(page, run)).resolves.toBe(
            "[setup](setup.pdf) [notes](https://github.com/org/repo/blob/main/docs/notes.txt)",
        );
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});
