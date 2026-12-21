import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { loadTargets } from "./config/targets.js";

const root = new URL("../", import.meta.url).pathname;
const documentPaths = [
    "README.md",
    "SECURITY.md",
    "RELEASING.md",
    ...(await readdir(join(root, "docs")))
        .filter((name) => name.endsWith(".md"))
        .map((name) => `docs/${name}`),
];
const documents = new Map(
    await Promise.all(
        documentPaths.map(async (path) => [
            path,
            await readFile(join(root, path), "utf8"),
        ]),
    ),
);
const readme = documents.get("README.md");
const action = parse(await readFile(join(root, "action.yml"), "utf8"));
const yamlBlocks = [...documents.values()].flatMap((text) =>
    [...text.matchAll(/```yaml\n([\s\S]*?)```/g)].map(([, block]) =>
        parse(block),
    ),
);

/**
 * Returns the sync configurations in a YAML block, either the block itself or
 * the `config` inputs of its action steps.
 */
function configsIn(block) {
    if (block?.targets) {
        return [block];
    }
    const steps = Array.isArray(block)
        ? block
        : Object.values(block?.jobs ?? {}).flatMap((job) => job.steps ?? []);
    return steps
        .map((step) => step?.with?.config)
        .filter((config) => config !== undefined)
        .map((config) => parse(config));
}

/**
 * Returns the anchor GitHub generates for a Markdown heading.
 */
function headingAnchor(heading) {
    return heading
        .toLowerCase()
        .replace(/[^a-z0-9 -]/g, "")
        .replaceAll(" ", "-");
}

/**
 * Removes code blocks and code spans, whose links are examples.
 */
function withoutCode(text) {
    return text.replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`\n]*`/g, "");
}

function anchorsOf(text) {
    return [...text.matchAll(/^#+ (.+)$/gm)].map(([, heading]) =>
        headingAnchor(heading),
    );
}

test("every configuration example passes the config validation", async () => {
    const configs = yamlBlocks.flatMap(configsIn);
    const cwd = await mkdtemp(join(tmpdir(), "bookstack-readme-"));
    try {
        expect(configs.length).toBeGreaterThanOrEqual(4);
        for (const config of configs) {
            await expect(
                loadTargets({ cwd, config: JSON.stringify(config) }),
            ).resolves.toMatchObject({ targets: expect.any(Array) });
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test.each([
    ["input", Object.keys(action.inputs)],
    ["output", Object.keys(action.outputs)],
])("documents every %s of action.yml in the README", (_kind, names) => {
    for (const name of names) {
        expect(readme).toContain(`| \`${name}\` |`);
    }
});

test("uses released versions in every usage example", () => {
    // The release guide tests a merge commit before its tag exists.
    const usageDocuments = [...documents]
        .filter(([path]) => path !== "RELEASING.md")
        .map(([, text]) => text);
    const versions = usageDocuments.flatMap((text) =>
        [
            ...text.matchAll(
                /uses: lazybytez\/sync-markdown-bookstack-action@(\S+)/g,
            ),
        ].map(([, version]) => version),
    );

    expect(new Set(versions)).toEqual(new Set(["v1.0.0", "v2"]));
});

test.each(documentPaths)(
    "links from %s to existing documents and headings",
    (path) => {
        const links = [
            ...withoutCode(documents.get(path)).matchAll(
                /\]\(([^)#\s]+\.md)(#[^)]+)?\)/g,
            ),
        ];
        for (const [, target, anchor] of links) {
            const linked = normalize(join(dirname(path), target));
            expect(documents.has(linked), `${path} links to ${target}`).toBe(
                true,
            );
            if (anchor) {
                expect(anchorsOf(documents.get(linked))).toContain(
                    anchor.slice(1),
                );
            }
        }
    },
);
