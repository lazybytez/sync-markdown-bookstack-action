import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summary } from "@actions/core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { reportRun } from "./report.js";

function logger() {
    return {
        group: vi.fn(async (_label, callback) => callback()),
        info: vi.fn(),
        warning: vi.fn(),
        error: vi.fn(),
        setOutput: vi.fn(),
    };
}

const targets = [
    {
        path: "docs",
        bookId: 12,
        warnings: ["Cleanup skipped"],
        operations: [
            { status: "created", kind: "chapter", source: "docs/ops" },
            { status: "updated", kind: "page", source: "docs/old.md" },
            {
                status: "failed",
                kind: "page",
                source: "docs/<guide>.md",
                reason: "Denied & <unsafe>",
            },
        ],
    },
    {
        path: "decisions",
        chapterId: 4,
        warnings: [],
        operations: [
            { status: "deleted", kind: "page", source: "decisions/gone.md" },
            {
                status: "adopted",
                kind: "page",
                source: "decisions/existing.md",
            },
            {
                status: "skipped",
                kind: "page",
                source: "decisions/unchanged.md",
            },
        ],
    },
];

test("groups every target and emits all counters and file annotations", async () => {
    const actions = logger();
    await reportRun(actions, { targets, dryRun: true });

    expect(actions.group.mock.calls.map(([label]) => label)).toEqual([
        "docs (book 12)",
        "decisions (chapter 4)",
    ]);
    expect(actions.info.mock.calls.map(([line]) => line)).toEqual([
        "Dry run: 🆕 created chapter docs/ops",
        "Dry run: 🔄 updated page docs/old.md",
        "Dry run: ❌ failed page docs/<guide>.md",
        "Dry run: 🗑️ deleted page decisions/gone.md",
        "Dry run: 🤝 adopted page decisions/existing.md",
        "Dry run: ⏭️ skipped page decisions/unchanged.md",
        "Dry run: 🆕 1 created, 🔄 1 updated, 🤝 1 adopted, 🗑️ 1 deleted, ⏭️ 1 skipped, ❌ 1 failed",
    ]);
    expect(actions.error).toHaveBeenCalledWith("Denied & <unsafe>", {
        file: "docs/<guide>.md",
    });
    expect(actions.warning).toHaveBeenCalledExactlyOnceWith("Cleanup skipped", {
        file: "docs",
    });
    expect(Object.fromEntries(actions.setOutput.mock.calls)).toEqual({
        created: 1,
        updated: 1,
        adopted: 1,
        deleted: 1,
        skipped: 1,
        failed: 1,
        total: 6,
    });
});

// core.summary keeps the summary file path of its first write for the whole process.
let summaryDirectory;

beforeAll(async () => {
    summaryDirectory = await mkdtemp(join(tmpdir(), "bookstack-summary-"));
    vi.stubEnv("GITHUB_STEP_SUMMARY", join(summaryDirectory, "summary.md"));
});

afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(summaryDirectory, { recursive: true, force: true });
});

async function summaryOf(result) {
    const file = join(summaryDirectory, "summary.md");
    await writeFile(file, "");
    summary.emptyBuffer();
    await reportRun(logger(), result, summary);
    return readFile(file, "utf8");
}

test("escapes the summary and lists failures and dry-run plans", async () => {
    const result = await summaryOf({ targets, dryRun: true });

    expect(result).toContain(
        "<li>docs/&lt;guide&gt;.md: Denied &amp; &lt;unsafe&gt;</li>",
    );
    expect(result).not.toContain("<unsafe>");
    expect(result).toContain(
        "<p><strong>Dry run:</strong> no changes were written to BookStack.</p>",
    );
    expect(result).toContain(
        "<details><summary>Planned changes</summary><ul><li>🆕 created chapter docs/ops</li><li>🔄 updated page docs/old.md</li><li>🗑️ deleted page decisions/gone.md</li><li>🤝 adopted page decisions/existing.md</li></ul></details>",
    );
});

test("says that nothing is planned in a dry run without changes", async () => {
    const result = await summaryOf({ targets: [], dryRun: true });

    expect(result).toContain("<p>No changes planned.</p>");
});

test("sets zero outputs on a fatal configuration failure", async () => {
    const actions = logger();
    await reportRun(actions, {
        targets: [],
        error: new Error("Invalid configuration"),
    });
    expect(actions.info).not.toHaveBeenCalled();
    expect(Object.fromEntries(actions.setOutput.mock.calls)).toEqual({
        created: 0,
        updated: 0,
        adopted: 0,
        deleted: 0,
        skipped: 0,
        failed: 0,
        total: 0,
    });
});

test("writes one row per target and a totals row", async () => {
    const result = await summaryOf({ targets });

    expect(result).toContain("<h2>BookStack Sync</h2>");
    expect(result).toContain(
        "<tr><td>docs (book 12)</td><td>1</td><td>1</td><td>0</td><td>0</td><td>0</td><td>1</td><td>3</td></tr>",
    );
    expect(result).toContain(
        "<tr><td>decisions (chapter 4)</td><td>0</td><td>0</td><td>1</td><td>1</td><td>1</td><td>0</td><td>3</td></tr>",
    );
    expect(result).toContain(
        "<tr><td>Totals</td><td>1</td><td>1</td><td>1</td><td>1</td><td>1</td><td>1</td><td>6</td></tr>",
    );
    expect(result).not.toContain("Dry run");
    expect(result).not.toContain("Planned changes");
});

test("counts a target that failed before any page as a failed item", async () => {
    const actions = logger();
    const broken = {
        path: "missing",
        bookId: 3,
        warnings: [],
        operations: [
            {
                status: "failed",
                kind: "target",
                source: "missing",
                reason: "Could not access target path",
            },
        ],
    };

    await reportRun(actions, { targets: [broken] });
    expect(Object.fromEntries(actions.setOutput.mock.calls)).toMatchObject({
        failed: 1,
        total: 1,
    });
    expect(actions.error).toHaveBeenCalledWith("Could not access target path", {
        file: "missing",
    });
});

test("lists a configuration error in the job summary", async () => {
    const result = await summaryOf({
        targets: [],
        error: new Error("config input: targets must be a non-empty list"),
    });

    expect(result).toContain(
        "<li>config input: targets must be a non-empty list</li>",
    );
});

test("warns instead of failing when the job summary cannot be written", async () => {
    const actions = logger();
    const broken = {
        addHeading: () => {
            throw new Error("disk full");
        },
    };

    await reportRun(actions, { targets }, broken);
    expect(actions.warning).toHaveBeenCalledWith(
        "Could not write the BookStack job summary: disk full",
    );
});

test("escapes quotes in planned changes", async () => {
    const result = await summaryOf({
        dryRun: true,
        targets: [
            {
                path: "docs",
                bookId: 12,
                warnings: [],
                operations: [
                    {
                        status: "created",
                        kind: "page",
                        source: `docs/it's "new".md`,
                    },
                ],
            },
        ],
    });

    expect(result).toContain(
        "<li>🆕 created page docs/it&#39;s &quot;new&quot;.md</li>",
    );
});

test("labels the columns and leaves out the failures without any", async () => {
    const result = await summaryOf({ targets: [targets[1]] });

    expect(result).toContain(
        "<tr><th>Target</th><th>🆕 Created</th><th>🔄 Updated</th><th>🤝 Adopted</th><th>🗑️ Deleted</th><th>⏭️ Skipped</th><th>❌ Failed</th><th>Total</th></tr>",
    );
    expect(result).not.toContain("Failures");
});

test("keeps a multi-line error inside its list item", async () => {
    const result = await summaryOf({
        targets: [],
        error: new Error(
            "config input: invalid YAML at line 2:\n\n![x](https://example.com/p.png)\r\nend",
        ),
    });

    expect(result).toContain(
        "<li>config input: invalid YAML at line 2:<br><br>![x](https://example.com/p.png)<br>end</li>",
    );
    expect(result).not.toMatch(/\n\s*\n/);
});

test("logs a file name with line breaks on one line", async () => {
    const actions = logger();
    const source = "docs/x\n::warning::injected\r\n.md";

    await reportRun(actions, {
        targets: [
            {
                path: "docs",
                bookId: 12,
                warnings: [],
                operations: [{ status: "created", kind: "page", source }],
            },
        ],
    });
    expect(actions.info.mock.calls).toEqual([
        ["🆕 created page docs/x\\n::warning::injected\\r\\n.md"],
        ["Total: 🆕 1 created"],
    ]);
});

test("logs a file name that holds a command of the runner as plain text", async () => {
    const actions = logger();
    const source = "docs/##[stop-commands]x.md";

    await reportRun(actions, {
        targets: [
            {
                path: "docs",
                bookId: 12,
                warnings: [],
                operations: [{ status: "created", kind: "page", source }],
            },
        ],
    });
    expect(actions.info.mock.calls[0]).toEqual([
        "🆕 created page docs/## [stop-commands]x.md",
    ]);
});

test("names a target by its slugs when they were not resolved", async () => {
    const actions = logger();
    const failure = {
        status: "failed",
        kind: "target",
        source: "ops",
        reason: "missing",
    };

    await reportRun(actions, {
        targets: [
            {
                path: "docs",
                bookSlug: "handbook",
                warnings: [],
                operations: [{ ...failure, source: "docs" }],
            },
            {
                path: "ops",
                bookSlug: "handbook",
                chapterSlug: "operations",
                warnings: [],
                operations: [failure],
            },
        ],
    });
    expect(actions.group.mock.calls.map(([label]) => label)).toEqual([
        "docs (book handbook)",
        "ops (chapter handbook/operations)",
    ]);
});

test("logs image uploads but counts only pages, chapters and targets", async () => {
    const actions = logger();
    const target = {
        path: "docs",
        bookId: 1,
        warnings: [],
        operations: [
            { status: "created", kind: "image", source: "docs/setup.png" },
            { status: "deleted", kind: "image", source: "docs/old.png" },
            { status: "updated", kind: "page", source: "docs/guide.md" },
        ],
    };

    await reportRun(actions, { targets: [target] });
    expect(actions.info.mock.calls.map(([line]) => line)).toEqual([
        "🆕 created image docs/setup.png",
        "🗑️ deleted image docs/old.png",
        "🔄 updated page docs/guide.md",
        "Total: 🔄 1 updated",
    ]);
    expect(Object.fromEntries(actions.setOutput.mock.calls)).toMatchObject({
        created: 0,
        deleted: 0,
        updated: 1,
        total: 1,
    });
});

test("names a deleted upload together with its page", async () => {
    const actions = logger();
    const target = {
        path: "docs",
        bookId: 1,
        warnings: [],
        operations: [
            {
                status: "deleted",
                kind: "image",
                source: "docs/guide.md",
                upload: "sync-abc.png",
            },
        ],
    };

    await reportRun(actions, { targets: [target] });
    expect(actions.info).toHaveBeenCalledWith(
        "🗑️ deleted image sync-abc.png of docs/guide.md",
    );
});
