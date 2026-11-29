import * as core from "@actions/core";
import { createBookStackClient } from "./bookstack/client.js";
import { loadTargets } from "./config/targets.js";
import { syncRepository } from "./sync/repository.js";

/**
 * Loads action inputs, runs the v2 sync, and fails the run after reporting errors.
 * @param {{actions?: typeof core, fetch?: typeof globalThis.fetch, cwd?: string, repository?: string}} [options]
 */
export async function runAction({
    actions = core,
    fetch,
    cwd = process.cwd(),
    repository = process.env.GITHUB_REPOSITORY,
} = {}) {
    try {
        const tokenSecret = actions.getInput("token-secret", {
            required: true,
        });
        actions.setSecret(tokenSecret);
        const configuration = await loadTargets({
            config: actions.getInput("config", { trimWhitespace: false }),
            configFile: actions.getInput("config-file"),
            cwd,
        });
        const repoTag = configuration.repoTag ?? repository;
        if (repoTag !== false && !repoTag) {
            throw new Error("Set GITHUB_REPOSITORY or configure repo-tag");
        }
        const client = createBookStackClient({
            baseUrl: actions.getInput("url", { required: true }),
            tokenId: actions.getInput("token-id", { required: true }),
            tokenSecret,
            fetch,
        });
        const dryRun =
            Boolean(actions.getInput("dry-run")) &&
            actions.getBooleanInput("dry-run");
        const deleteOrphans =
            Boolean(actions.getInput("delete-orphans")) &&
            actions.getBooleanInput("delete-orphans");
        const targets = await syncRepository({
            client,
            configuration,
            repoTag,
            dryRun,
            deleteOrphans,
        });
        const failures = [];
        for (const target of targets) {
            for (const warning of target.warnings) {
                actions.warning(warning);
            }
            for (const operation of target.operations) {
                if (operation.status === "failed") {
                    failures.push(`${operation.source}: ${operation.reason}`);
                } else {
                    actions.info(
                        `${dryRun ? "Dry run: " : ""}${operation.status} ${operation.kind} ${operation.source}`,
                    );
                }
            }
        }
        if (failures.length) {
            actions.setFailed(
                `BookStack sync failed for ${failures.length} items:\n${failures.join("\n")}`,
            );
        }
        return { targets, dryRun };
    } catch (error) {
        actions.setFailed(error.message);
        return { targets: [], error };
    }
}
