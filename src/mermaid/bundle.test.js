import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const bundle = fileURLToPath(new URL("../../dist/index.js", import.meta.url));
const { CI, CHROME_PATH, PATH, RUNNER_TOOL_CACHE } = process.env;
const hasChrome = Boolean(CI || CHROME_PATH);
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

let workspace;
beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "bookstack-mermaid-"));
});
afterEach(async () => rm(workspace, { recursive: true, force: true }));

/** Serves the few BookStack routes that a page with one diagram needs. */
function bookstack(uploads) {
    let page = { id: 7, book_id: 42, type: "page" };
    return createServer(async (request, response) => {
        const { pathname } = new URL(request.url, "http://localhost");
        const chunks = await request.toArray();
        let result = { data: [], total: 0, contents: [] };
        if (pathname === "/api/image-gallery" && request.method === "POST") {
            const form = await new Response(Buffer.concat(chunks), {
                headers: { "Content-Type": request.headers["content-type"] },
            }).formData();
            uploads.push(Buffer.from(await form.get("image").arrayBuffer()));
            result = {
                id: 9,
                type: "gallery",
                name: form.get("name"),
                uploaded_to: 7,
                url: "http://localhost/diagram.png",
            };
        } else if (pathname.startsWith("/api/pages")) {
            page = { ...page, ...JSON.parse(Buffer.concat(chunks)) };
            result = page;
        }
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(result));
    });
}

async function sync(diagram, uploads) {
    const server = bookstack(uploads);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    await writeFile(
        join(workspace, "bookstack.yaml"),
        "mermaid: true\ntargets:\n  - path: guide.md\n    book-id: 42\n",
    );
    await writeFile(
        join(workspace, "guide.md"),
        `\`\`\`mermaid\n${diagram}\n\`\`\`\n`,
    );
    try {
        return await execFileAsync(process.execPath, [bundle], {
            cwd: workspace,
            env: {
                CHROME_PATH,
                PATH,
                RUNNER_TOOL_CACHE,
                GITHUB_REPOSITORY: "org/repo",
                INPUT_URL: `http://127.0.0.1:${server.address().port}`,
                "INPUT_TOKEN-ID": "test-id",
                "INPUT_TOKEN-SECRET": "test-secret",
            },
        }).catch((error) => error);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

test.runIf(hasChrome)(
    "the committed bundle renders a diagram with Chrome",
    { timeout: 60_000 },
    async () => {
        const uploads = [];

        await sync("graph LR\n  A --> B", uploads);
        expect(uploads).toHaveLength(1);
        expect(uploads[0].subarray(0, 8)).toEqual(PNG_SIGNATURE);
    },
);

test.runIf(hasChrome)(
    "the committed bundle reports the error of a broken diagram",
    { timeout: 60_000 },
    async () => {
        const uploads = [];

        const { stdout } = await sync("graph LR\n  A --> --> B[", uploads);
        expect(stdout).toContain(
            "Could not render diagram 1: Mermaid could not render the diagram: ",
        );
        expect(uploads).toHaveLength(0);
    },
);
