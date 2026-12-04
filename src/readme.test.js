import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { loadTargets } from "./config/targets.js";

const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
const action = parse(
    await readFile(new URL("../action.yml", import.meta.url), "utf8"),
);
const yamlBlocks = [...readme.matchAll(/```yaml\n([\s\S]*?)```/g)].map(
    ([, block]) => parse(block),
);

/**
 * Returns the sync configurations in a README YAML block, either the block
 * itself or the `config` inputs of its action steps.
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

test("every configuration example passes the config validation", async () => {
    const configs = yamlBlocks.flatMap(configsIn);
    const cwd = await mkdtemp(join(tmpdir(), "bookstack-readme-"));
    try {
        expect(configs.length).toBeGreaterThanOrEqual(3);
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
])("documents every %s of action.yml", (_kind, names) => {
    for (const name of names) {
        expect(readme).toContain(`| \`${name}\` |`);
    }
});

test("uses the v2.0.0 release in every v2 usage example", () => {
    const versions = [
        ...readme.matchAll(
            /uses: lazybytez\/sync-markdown-bookstack-action@(\S+)/g,
        ),
    ].map(([, version]) => version);

    expect(new Set(versions)).toEqual(new Set(["v1", "v2.0.0"]));
});
