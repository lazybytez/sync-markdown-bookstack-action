import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { exceedsTagLength, MAX_TAG_LENGTH } from "../bookstack/limits.js";
import { isWithin } from "./workspace.js";
import { isMapping, parseYamlMapping, rejectUnknownKeys } from "./yaml.js";

const CONFIG_KEYS = Object.freeze(["targets", "repo-tag", "attachments"]);
const TARGET_KEYS = Object.freeze([
    "path",
    "book-id",
    "chapter-id",
    "include",
    "exclude",
]);
const DEFAULT_CONFIG_FILE = "bookstack.yaml";

/**
 * @typedef {object} Target
 * @property {string} path Absolute path of the target.
 * @property {number} [bookId]
 * @property {number} [chapterId]
 * @property {string[]} [include]
 * @property {string[]} [exclude]
 */

/**
 * @typedef {object} Configuration
 * @property {Target[]} targets
 * @property {string} source Where the configuration came from, for messages.
 * @property {string} cwd Directory that target paths are relative to.
 * @property {string|false} [repoTag]
 * @property {string[]} attachments Globs of the files that are uploaded as
 *   attachments, relative to `cwd`.
 */

function isNonBlank(value) {
    return typeof value === "string" && value.trim() !== "";
}

function readGlobs(target, key, label) {
    if (!Object.hasOwn(target, key)) {
        return undefined;
    }

    const globs = target[key];
    if (!Array.isArray(globs) || !globs.every(isNonBlank)) {
        throw new Error(
            `${label}: ${key} must be a list of non-empty glob strings`,
        );
    }
    return globs;
}

/**
 * Reads a book or chapter ID. Digits in a string are accepted as well,
 * because YAML users often quote numbers.
 */
function readId(target, key, label) {
    const input = target[key];
    const id =
        typeof input === "string" && /^\d+$/.test(input)
            ? Number(input)
            : input;
    if (!Number.isSafeInteger(id) || id < 1) {
        throw new Error(`${label}: ${key} must be a positive integer`);
    }
    return id;
}

function readDestination(target, label) {
    const hasBook = Object.hasOwn(target, "book-id");
    const hasChapter = Object.hasOwn(target, "chapter-id");
    if (hasBook === hasChapter) {
        throw new Error(`${label}: set exactly one of book-id or chapter-id`);
    }

    return hasBook
        ? { bookId: readId(target, "book-id", label) }
        : { chapterId: readId(target, "chapter-id", label) };
}

function targetLabel(target, number, source) {
    const name = `${source}: target ${number}`;
    return isNonBlank(target?.path)
        ? `${name} (path ${JSON.stringify(target.path)})`
        : name;
}

/**
 * Validates one entry of `targets` and resolves its path against `cwd`.
 * @returns {Target}
 */
function readTarget(target, number, cwd, source) {
    const label = targetLabel(target, number, source);
    if (!isMapping(target)) {
        throw new Error(`${label} must be a mapping`);
    }
    try {
        rejectUnknownKeys(target, TARGET_KEYS);
    } catch (error) {
        throw new Error(`${label}: ${error.message}`);
    }
    if (!isNonBlank(target.path)) {
        throw new Error(`${label}: path must be a non-empty string`);
    }

    return {
        path: resolve(cwd, target.path),
        ...readDestination(target, label),
        include: readGlobs(target, "include", label),
        exclude: readGlobs(target, "exclude", label),
    };
}

/**
 * Reads all targets and rejects two targets with the same path.
 * @returns {Target[]}
 */
function readTargets(entries, cwd, source) {
    if (!Array.isArray(entries) || entries.length === 0) {
        throw new Error(`${source}: targets must be a non-empty list`);
    }

    const targets = [];
    for (const [index, entry] of entries.entries()) {
        const target = readTarget(entry, index + 1, cwd, source);
        const duplicate = targets.findIndex(({ path }) => path === target.path);
        if (duplicate !== -1) {
            throw new Error(
                `${source}: target ${index + 1} (path ${JSON.stringify(entry.path)}) has the same path as target ${duplicate + 1}`,
            );
        }
        targets.push(target);
    }
    return targets;
}

function readRepoTag(config, source) {
    const repoTag = config["repo-tag"];
    if (repoTag === undefined || repoTag === false) {
        return repoTag;
    }
    if (!isNonBlank(repoTag)) {
        throw new Error(
            `${source}: repo-tag must be false or a non-empty string`,
        );
    }
    if (exceedsTagLength(repoTag.trim())) {
        throw new Error(
            `${source}: repo-tag can have at most ${MAX_TAG_LENGTH} characters`,
        );
    }
    return repoTag.trim();
}

/**
 * Parses and validates a configuration document.
 * @returns {Configuration}
 */
function parseConfig(yaml, source, cwd) {
    let config;
    try {
        config = parseYamlMapping(yaml, { keys: CONFIG_KEYS, name: "config" });
    } catch (error) {
        throw new Error(`${source}: ${error.message}`);
    }

    const repoTag = readRepoTag(config, source);
    const attachments = readGlobs(config, "attachments", source) ?? [];
    const targets = readTargets(config.targets, cwd, source);
    return { targets, source, cwd, repoTag, attachments };
}

/**
 * Reads a configuration file, which must be a regular file inside the
 * workspace.
 * @param {string} path Absolute path of the file.
 * @param {string} cwd
 */
async function readConfigFile(path, cwd) {
    try {
        const file = await realpath(path);
        if (!isWithin(await realpath(cwd), file)) {
            throw new Error("resolves outside the workspace");
        }
        if (!(await stat(file)).isFile()) {
            throw new Error("must be a regular file");
        }
        return await readFile(file, "utf8");
    } catch (error) {
        throw new Error(
            `Could not read config file "${path}": ${error.code ?? error.message}`,
        );
    }
}

/**
 * Loads the sync configuration from inline YAML, or else from a config file
 * or `bookstack.yaml`.
 * @param {object} [options]
 * @param {string} [options.config] Inline YAML, from the `config` input.
 * @param {string} [options.configFile] Path from the `config-file` input.
 * @param {string} [options.cwd] Directory that paths are relative to.
 * @returns {Promise<Configuration>}
 */
export async function loadTargets({
    config = "",
    configFile = "",
    cwd = process.cwd(),
} = {}) {
    if (config.trim()) {
        if (configFile) {
            throw new Error("Set either config or config-file, not both");
        }
        return parseConfig(config, "config input", cwd);
    }

    const path = resolve(cwd, configFile || DEFAULT_CONFIG_FILE);
    const yaml = await readConfigFile(path, cwd);
    return parseConfig(yaml, `config file "${path}"`, cwd);
}
