import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);

test("the committed bundle creates, skips and updates a tracked page", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "bookstack-action-"));
    const writes = [];
    const authorizations = [];
    let page;
    const server = createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) {
            chunks.push(chunk);
        }
        authorizations.push(request.headers.authorization);
        const path = new URL(request.url, "http://localhost").pathname;
        let result;
        if (path === "/api/search") {
            result = { data: page ? [page] : [], total: page ? 1 : 0 };
        } else if (path === "/api/books/42") {
            result = {
                contents: page
                    ? [{ id: page.id, name: page.name, type: "page" }]
                    : [],
            };
        } else {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            writes.push({ method: request.method, path, body });
            page = { ...body, id: 7, book_id: 42, type: "page" };
            result = page;
        }
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(result));
    });

    try {
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        await copyFile(
            new URL("../dist/index.js", import.meta.url),
            join(workspace, "index.js"),
        );
        await copyFile(
            new URL("../package.json", import.meta.url),
            join(workspace, "package.json"),
        );
        await writeFile(
            join(workspace, "bookstack.yaml"),
            "targets:\n  - path: guide.md\n    book-id: 42\n",
        );
        await writeFile(
            join(workspace, "guide.md"),
            "# Guide\n\nOriginal content.\n",
        );

        const runAction = () =>
            execFileAsync(process.execPath, ["index.js"], {
                cwd: workspace,
                env: {
                    GITHUB_REPOSITORY: "org/repo",
                    INPUT_URL: `http://127.0.0.1:${server.address().port}/`,
                    "INPUT_TOKEN-ID": "test-id",
                    "INPUT_TOKEN-SECRET": "test-secret",
                },
                timeout: 5000,
            });

        await runAction();
        await runAction();
        await writeFile(
            join(workspace, "guide.md"),
            "# Renamed guide\n\nUpdated content.\n",
        );
        await runAction();

        expect(writes).toMatchObject([
            {
                method: "POST",
                path: "/api/pages",
                body: {
                    book_id: 42,
                    name: "Guide",
                    markdown: "Original content.",
                },
            },
            {
                method: "PUT",
                path: "/api/pages/7",
                body: {
                    book_id: 42,
                    name: "Renamed guide",
                    markdown: "Updated content.",
                },
            },
        ]);
        expect(new Set(authorizations)).toEqual(
            new Set(["Token test-id:test-secret"]),
        );
        expect(page.tags).toContainEqual({
            name: "sync-source",
            value: "guide.md",
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
        await rm(workspace, { recursive: true, force: true });
    }
});
