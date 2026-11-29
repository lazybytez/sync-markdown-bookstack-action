import * as core from "@actions/core";
import { createBookStackClient } from "./bookstack/client.js";
import { loadTargets } from "./config/targets.js";
import { syncRepository } from "./sync/repository.js";

/**
 * Reads an optional boolean input. An empty input counts as `false`, so the
 * input does not need a default in action.yml.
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
 * Loads the configuration, connects to BookStack and syncs all targets.
 * @param {typeof core} actions
 * @param {{fetch?: typeof globalThis.fetch, cwd: string, repository?: string, dryRun: boolean, deleteOrphans: boolean}} options
 */
async function runSync(actions, { fetch, cwd, repository, ...flags }) {
    const tokenSecret = actions.getInput("token-secret", { required: true });
    actions.setSecret(tokenSecret);
    const configuration = await loadTargets({
        config: actions.getInput("config", { trimWhitespace: false }),
        configFile: actions.getInput("config-file"),
        cwd,
    });
    const repoTag = resolveRepoTag(configuration, repository);
    const client = createBookStackClient({
        baseUrl: actions.getInput("url", { required: true }),
        tokenId: actions.getInput("token-id", { required: true }),
        tokenSecret,
        fetch,
    });
    return syncRepository({ client, configuration, repoTag, ...flags });
}

/**
 * Keeps a log message on one line. The runner reads log lines that start with
 * `::` as workflow commands, so a file name with a line break could otherwise
 * issue one. `core.info` writes its message unchanged.
 * @param {string} text
 */
function singleLine(text) {
    return text.replaceAll("\r", "\\r").replaceAll("\n", "\\n");
}

function logTargets(actions, targets, dryRun) {
    const prefix = dryRun ? "Dry run: " : "";
    for (const { warnings, operations } of targets) {
        for (const warning of warnings) {
            actions.warning(warning);
        }
        for (const { status, kind, source } of operations) {
            if (status !== "failed") {
                actions.info(
                    singleLine(`${prefix}${status} ${kind} ${source}`),
                );
            }
        }
    }
}

/**
 * Builds the message that fails the action run, listing every failed item.
 * @param {{operations: object[]}[]} targets
 * @returns {string|undefined} Nothing when no item failed.
 */
function failureMessage(targets) {
    const failures = targets
        .flatMap(({ operations }) => operations)
        .filter(({ status }) => status === "failed")
        .map(({ source, reason }) => `${source}: ${reason}`);
    if (failures.length === 0) {
        return undefined;
    }
    const count = failures.length === 1 ? "1 item" : `${failures.length} items`;
    return `BookStack sync failed for ${count}:\n${failures.join("\n")}`;
}

/**
 * Runs the action. It reads the inputs, syncs all targets, logs the result
 * and fails the run when the sync or any item failed.
 * @param {{actions?: typeof core, fetch?: typeof globalThis.fetch, cwd?: string, repository?: string}} [options]
 * @returns {Promise<{targets: object[], dryRun: boolean, error?: Error}>}
 */
export async function runAction({
    actions = core,
    fetch,
    cwd = process.cwd(),
    repository = process.env.GITHUB_REPOSITORY,
} = {}) {
    const result = { targets: [], dryRun: false };
    try {
        result.dryRun = readFlag(actions, "dry-run");
        result.targets = await runSync(actions, {
            fetch,
            cwd,
            repository,
            dryRun: result.dryRun,
            deleteOrphans: readFlag(actions, "delete-orphans"),
        });
    } catch (error) {
        result.error = error;
    }
    logTargets(actions, result.targets, result.dryRun);
    const failure = result.error?.message ?? failureMessage(result.targets);
    if (failure) {
        actions.setFailed(failure);
    }
    return result;
}
