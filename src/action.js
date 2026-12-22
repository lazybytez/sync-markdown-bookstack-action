import * as core from "@actions/core";
import { createBookStackClient } from "./bookstack/client.js";
import { loadTargets } from "./config/targets.js";
import { createKrokiClient } from "./kroki/client.js";
import { createMermaidRenderer } from "./mermaid/renderer.js";
import { repositoryLocation } from "./sync/links.js";
import { describeFailures, reportRun } from "./sync/report.js";
import { syncRepository } from "./sync/repository.js";

/** Input names as declared in action.yml. */
const INPUTS = Object.freeze({
    url: "url",
    tokenId: "token-id",
    tokenSecret: "token-secret",
    config: "config",
    configFile: "config-file",
    dryRun: "dry-run",
    deleteOrphans: "delete-orphans",
});

/**
 * Reads an optional boolean input.
 *
 * An empty input counts as `false`, so the input does not need a default in
 * action.yml.
 * @param {typeof core} actions
 * @param {string} name
 */
function readFlag(actions, name) {
    return actions.getInput(name) !== "" && actions.getBooleanInput(name);
}

function resolveRepoTag(configuration, repository) {
    const repoTag = configuration.repoTag ?? repository;
    if (repoTag !== false && !repoTag) {
        throw new Error("Set GITHUB_REPOSITORY or configure repo-tag");
    }
    return repoTag;
}

/**
 * Creates the renderer of the Mermaid diagrams, with Chrome or with Kroki.
 * @returns {{render: (source: string) => Promise<Buffer>, close?: () => Promise<void>}|undefined}
 *   Nothing when diagrams stay code blocks.
 */
function createDiagramRenderer({ mermaid, krokiUrl }, { fetch, script }) {
    if (mermaid) {
        return createMermaidRenderer({ script });
    }
    if (krokiUrl) {
        const kroki = createKrokiClient({ url: krokiUrl, fetch });
        return { render: (source) => kroki.render("mermaid", source) };
    }
    return undefined;
}

/**
 * Loads the configuration, connects to BookStack and syncs all targets.
 * @param {typeof core} actions
 * @param {{fetch?: typeof globalThis.fetch, cwd: string, repository?: string, location?: import("./sync/links.js").RepositoryLocation, mermaidScript?: string, dryRun: boolean, deleteOrphans: boolean}} options
 */
async function runSync(
    actions,
    { fetch, cwd, repository, mermaidScript, ...settings },
) {
    const tokenSecret = actions.getInput(INPUTS.tokenSecret, {
        required: true,
    });
    actions.setSecret(tokenSecret);

    const configuration = await loadTargets({
        config: actions.getInput(INPUTS.config, { trimWhitespace: false }),
        configFile: actions.getInput(INPUTS.configFile),
        cwd,
    });
    const repoTag = resolveRepoTag(configuration, repository);
    const baseUrl = actions.getInput(INPUTS.url, { required: true });
    const client = createBookStackClient({
        baseUrl,
        tokenId: actions.getInput(INPUTS.tokenId, { required: true }),
        tokenSecret,
        fetch,
    });

    const diagrams = createDiagramRenderer(configuration, {
        fetch,
        script: mermaidScript,
    });
    try {
        return await syncRepository({
            client,
            configuration,
            repoTag,
            baseUrl,
            diagrams,
            ...settings,
        });
    } finally {
        await diagrams?.close?.();
    }
}

/**
 * Builds the message that fails the action run, listing every failed item.
 * @param {{operations: object[]}[]} targets
 * @returns {string|undefined} Nothing when no item failed.
 */
function failureMessage(targets) {
    const failures = describeFailures(targets);
    if (failures.length === 0) {
        return undefined;
    }

    const count = failures.length === 1 ? "1 item" : `${failures.length} items`;
    return `BookStack sync failed for ${count}:\n${failures.join("\n")}`;
}

/**
 * Runs the action.
 *
 * It reads the inputs, syncs all targets, reports the result and fails the
 * run when the sync or any item failed. The job summary is written only when
 * GitHub provides one.
 * @param {{actions?: typeof core, fetch?: typeof globalThis.fetch, cwd?: string, repository?: string, location?: import("./sync/links.js").RepositoryLocation, mermaidScript?: string}} [options]
 * @returns {Promise<{targets: object[], dryRun: boolean, error?: Error}>}
 */
export async function runAction({
    actions = core,
    fetch,
    cwd = process.cwd(),
    repository = process.env.GITHUB_REPOSITORY,
    location = repositoryLocation(process.env),
    mermaidScript,
} = {}) {
    const result = { targets: [], dryRun: false };
    try {
        result.dryRun = readFlag(actions, INPUTS.dryRun);
        result.targets = await runSync(actions, {
            fetch,
            cwd,
            repository,
            location,
            mermaidScript,
            dryRun: result.dryRun,
            deleteOrphans: readFlag(actions, INPUTS.deleteOrphans),
        });
    } catch (error) {
        result.error = error;
    }

    await reportRun(
        actions,
        result,
        process.env.GITHUB_STEP_SUMMARY ? actions.summary : undefined,
    );
    const failure = result.error?.message ?? failureMessage(result.targets);
    if (failure) {
        actions.setFailed(failure);
    }
    return result;
}
