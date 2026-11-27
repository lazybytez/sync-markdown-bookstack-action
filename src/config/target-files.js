import { realpath, stat } from "node:fs/promises";
import { glob } from "glob";
import { isWithin } from "./workspace.js";

const DEFAULT_INCLUDE = ["**/*.md"];

async function resolveTarget(target, label, workspace) {
    let path;
    let info;
    try {
        path = await realpath(target.path);
        info = await stat(path);
    } catch (error) {
        throw new Error(
            `${label}: Could not access target path "${target.path}" (${error.code})`,
        );
    }
    if (!isWithin(workspace, path)) {
        throw new Error(
            `${label}: target path "${target.path}" resolves outside the workspace`,
        );
    }
    if (!info.isDirectory() && !info.isFile()) {
        throw new Error(
            `${label}: target path "${target.path}" must be a directory or regular file`,
        );
    }
    if (
        info.isFile() &&
        (target.include !== undefined || target.exclude !== undefined)
    ) {
        throw new Error(
            `${label}: target path "${target.path}" is a file, so include and exclude do not apply`,
        );
    }
    return { target, path, directory: info.isDirectory() };
}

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

function ownerOf(file, mostSpecificFirst) {
    return mostSpecificFirst.find(({ path, directory }) =>
        directory ? isWithin(path, file) : path === file,
    );
}

async function candidateFiles({ target, path, directory }) {
    if (!directory) {
        return [path];
    }
    const matches = await glob(target.include ?? DEFAULT_INCLUDE, {
        cwd: path,
        withFileTypes: true,
        realpath: true,
        nodir: true,
        dot: true,
        ignore: target.exclude ?? [],
    });
    return matches
        .filter((match) => match.isFile())
        .map((match) => match.fullpath());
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
 * Selects absolute file paths for each configured target in configuration order.
 * The most specific path owns a file even when its filters omit that file.
 * With `continueOnError`, a broken target is returned with its `error` instead
 * of failing the whole selection.
 *
 * @param {Awaited<ReturnType<import("./targets.js").loadTargets>>} configuration
 * @param {{continueOnError?: boolean}} [options]
 */
export async function selectTargetFiles(
    { targets, source, cwd },
    { continueOnError = false } = {},
) {
    const workspace = await realpath(cwd);
    const entries = await Promise.all(
        targets.map(async (target, index) => {
            const label = `${source}: target ${index + 1}`;
            try {
                return await resolveTarget(target, label, workspace);
            } catch (error) {
                return { target, error };
            }
        }),
    );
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
