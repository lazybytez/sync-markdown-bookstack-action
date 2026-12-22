import { realpath, stat } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { glob } from "glob";
import { minimatch } from "minimatch";
import { isGitMetadata, isWithin } from "./workspace.js";

const DEFAULT_INCLUDE = Object.freeze(["**/*.md"]);
const GIT_METADATA = "**/.git/**";

/**
 * @typedef {object} TargetEntry A target with its resolved path.
 * @property {import("./targets.js").Target} target
 * @property {string} [path] Real path, missing when it could not be resolved.
 * @property {boolean} [directory]
 * @property {Error} [error]
 */

async function accessTarget(target, label) {
    try {
        const path = await realpath(target.path);
        return { path, info: await stat(path) };
    } catch (error) {
        throw new Error(
            `${label}: Could not access target path "${target.path}" (${error.code})`,
        );
    }
}

function hasFilters(target) {
    return target.include !== undefined || target.exclude !== undefined;
}

/**
 * Resolves a target path and checks that it is a directory or regular file
 * inside the workspace and outside Git metadata.
 * @returns {Promise<TargetEntry>}
 */
async function resolveTarget(target, label, workspace) {
    const { path, info } = await accessTarget(target, label);
    const quoted = `target path "${target.path}"`;
    if (!isWithin(workspace, path)) {
        throw new Error(`${label}: ${quoted} resolves outside the workspace`);
    }
    if (isGitMetadata(relative(workspace, path))) {
        throw new Error(`${label}: ${quoted} resolves inside Git metadata`);
    }
    if (!info.isDirectory() && !info.isFile()) {
        throw new Error(
            `${label}: ${quoted} must be a directory or regular file`,
        );
    }
    if (info.isFile() && hasFilters(target)) {
        throw new Error(
            `${label}: ${quoted} is a file, so include and exclude do not apply`,
        );
    }

    return { target, path, directory: info.isDirectory() };
}

/**
 * Resolves every target. A target that fails keeps its error instead of
 * failing the others.
 * @returns {Promise<TargetEntry[]>}
 */
function resolveTargets(targets, source, workspace) {
    return Promise.all(
        targets.map(async (target, index) => {
            const label = `${source}: target ${index + 1}`;
            try {
                return await resolveTarget(target, label, workspace);
            } catch (error) {
                return { target, error };
            }
        }),
    );
}

/**
 * Marks both targets with an error when two of them resolve to the same path,
 * for example through a symlink.
 * @param {TargetEntry[]} entries
 */
function markSharedPaths(entries, source) {
    for (const [index, entry] of entries.entries()) {
        if (entry.path === undefined) {
            continue;
        }

        const first = entries.findIndex(({ path }) => path === entry.path);
        if (first !== index) {
            const error = new Error(
                `${source}: target ${index + 1} (path "${entry.target.path}") resolves to the same path as target ${first + 1}`,
            );
            entry.error ??= error;
            entries[first].error ??= error;
        }
    }
}

/**
 * Returns the entry that owns a file, which is the first entry containing it
 * in a list sorted from the most specific path to the least specific. A file
 * target contains only itself.
 */
function ownerOf(file, mostSpecificFirst) {
    return mostSpecificFirst.find(({ path }) => isWithin(path, file));
}

/**
 * Checks whether a path relative to the target matches its include globs and
 * none of its exclude globs, outside Git metadata.
 * @param {string} path
 * @param {import("./targets.js").Target} target
 */
function isSelected(path, target) {
    const matches = (glob) => minimatch(path, glob, { dot: true });
    return (
        !isGitMetadata(path) &&
        (target.include ?? DEFAULT_INCLUDE).some(matches) &&
        !(target.exclude ?? []).some(matches)
    );
}

/**
 * Lists the regular files a target matches, before ownership is applied.
 *
 * A symlink is followed only when the file it points to is selected by the
 * target itself, so a link cannot pull in another file of the workspace.
 * @param {TargetEntry} entry
 * @returns {Promise<string[]>}
 */
async function candidateFiles({ target, path, directory }) {
    if (!directory) {
        return [path];
    }

    const matches = await glob(target.include ?? DEFAULT_INCLUDE, {
        cwd: path,
        nodir: true,
        dot: true,
        ignore: [...(target.exclude ?? []), GIT_METADATA],
    });
    const files = [];
    for (const match of matches) {
        const linked = resolve(path, match);
        const file = await realpath(linked).catch(() => undefined);
        if (file === undefined) {
            continue;
        }

        const followed = file !== linked;
        if (followed && !isSelected(relative(path, file), target)) {
            continue;
        }
        if ((await stat(file)).isFile()) {
            files.push(file);
        }
    }
    return [...new Set(files)];
}

async function selectFiles(entry, mostSpecificFirst) {
    const result = { ...entry.target, resolvedPath: entry.path };
    if (entry.error) {
        return { ...result, error: entry.error };
    }

    try {
        const files = (await candidateFiles(entry)).filter(
            (file) => ownerOf(file, mostSpecificFirst) === entry,
        );
        return { ...result, files: files.sort() };
    } catch (error) {
        return { ...result, error };
    }
}

/**
 * Selects absolute file paths for each configured target in configuration
 * order.
 *
 * The most specific path owns a file even when its filters omit that file.
 * With `continueOnError`, a broken target is returned with its `error`
 * instead of failing the whole selection.
 * @param {import("./targets.js").Configuration} configuration
 * @param {{continueOnError?: boolean}} [options]
 */
export async function selectTargetFiles(
    { targets, source, cwd },
    { continueOnError = false } = {},
) {
    const workspace = await realpath(cwd);
    const entries = await resolveTargets(targets, source, workspace);
    markSharedPaths(entries, source);

    const mostSpecificFirst = entries
        .filter(({ path }) => path !== undefined)
        .sort((left, right) => right.path.length - left.path.length);
    const results = await Promise.all(
        entries.map((entry) => selectFiles(entry, mostSpecificFirst)),
    );

    const failed = results.find(({ error }) => error);
    if (failed && !continueOnError) {
        throw failed.error;
    }
    return results;
}
