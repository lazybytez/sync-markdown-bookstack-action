import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { exceedsTagLength, MAX_TAG_LENGTH } from "../bookstack/limits.js";
import { isWithin } from "./workspace.js";
import { isMapping, parseYamlMapping, rejectUnknownKeys } from "./yaml.js";

/**
 * Keys of the configuration document.
 */
const CONFIG_KEY = Object.freeze({
    targets: "targets",
    repoTag: "repo-tag",
    attachments: "attachments",
    mermaid: "mermaid",
    krokiUrl: "kroki-url",
});

const KROKI_PROTOCOLS = ["http:", "https:"];

/**
 * Keys of one target.
 */
const TARGET_KEY = Object.freeze({
    path: "path",
    bookId: "book-id",
    bookSlug: "book-slug",
    chapterId: "chapter-id",
    chapterSlug: "chapter-slug",
    include: "include",
    exclude: "exclude",
});

const CONFIG_KEYS = Object.freeze(Object.values(CONFIG_KEY));
const TARGET_KEYS = Object.freeze(Object.values(TARGET_KEY));
const DEFAULT_CONFIG_FILE = "bookstack.yaml";

/**
 * @typedef {object} Target
 * @property {string} path Absolute path of the target.
 * @property {number} [bookId]
 * @property {string} [bookSlug] The book by its slug, until it is resolved.
 * @property {number} [chapterId]
 * @property {string} [chapterSlug] The chapter by its slug within the book,
 *   until it is resolved.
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
 * @property {boolean} mermaid Whether Chrome renders Mermaid diagrams.
 * @property {string} [krokiUrl] Kroki server that renders Mermaid diagrams.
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

function readSlug(target, key, label) {
    const slug = target[key];
    if (!isNonBlank(slug)) {
        throw new Error(`${label}: ${key} must be a non-empty string`);
    }
    return slug.trim();
}

/**
 * Reads the book of a target, by ID or by slug. Returns nothing when the
 * target names no book.
 */
function readBook(target, label) {
    const hasId = Object.hasOwn(target, TARGET_KEY.bookId);
    const hasSlug = Object.hasOwn(target, TARGET_KEY.bookSlug);
    if (hasId && hasSlug) {
        throw new Error(
            `${label}: set only one of ${TARGET_KEY.bookId} or ${TARGET_KEY.bookSlug}`,
        );
    }
    if (hasId) {
        return { bookId: readId(target, TARGET_KEY.bookId, label) };
    }
    if (hasSlug) {
        return { bookSlug: readSlug(target, TARGET_KEY.bookSlug, label) };
    }
    return undefined;
}

/**
 * Reads where a target syncs to.
 *
 * A book is named by its ID or its slug. A chapter is named by its ID, or by
 * its slug together with its book, because chapter slugs are only unique
 * within a book.
 * @returns {Pick<Target, "bookId" | "bookSlug" | "chapterId" | "chapterSlug">}
 */
function readDestination(target, label) {
    const has = (key) => Object.hasOwn(target, TARGET_KEY[key]);
    if (has("chapterId")) {
        if (has("bookId") || has("bookSlug") || has("chapterSlug")) {
            throw new Error(
                `${label}: ${TARGET_KEY.chapterId} cannot be combined with ${TARGET_KEY.bookId}, ${TARGET_KEY.bookSlug} or ${TARGET_KEY.chapterSlug}`,
            );
        }
        return { chapterId: readId(target, TARGET_KEY.chapterId, label) };
    }

    const book = readBook(target, label);
    if (!has("chapterSlug")) {
        if (!book) {
            throw new Error(
                `${label}: set ${TARGET_KEY.bookId}, ${TARGET_KEY.bookSlug}, ${TARGET_KEY.chapterId} or ${TARGET_KEY.chapterSlug}`,
            );
        }
        return book;
    }

    if (!book) {
        throw new Error(
            `${label}: ${TARGET_KEY.chapterSlug} needs ${TARGET_KEY.bookId} or ${TARGET_KEY.bookSlug}, because chapter slugs are only unique within a book`,
        );
    }
    const chapterSlug = readSlug(target, TARGET_KEY.chapterSlug, label);
    return { ...book, chapterSlug };
}

/**
 * Checks whether a target syncs into a chapter instead of a book.
 * @param {Target} target
 */
export function isChapterTarget(target) {
    return target.chapterId !== undefined || target.chapterSlug !== undefined;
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
        throw new Error(
            `${label}: ${TARGET_KEY.path} must be a non-empty string`,
        );
    }

    return {
        path: resolve(cwd, target.path),
        ...readDestination(target, label),
        include: readGlobs(target, TARGET_KEY.include, label),
        exclude: readGlobs(target, TARGET_KEY.exclude, label),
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
    const repoTag = config[CONFIG_KEY.repoTag];
    if (repoTag === undefined || repoTag === false) {
        return repoTag;
    }
    if (!isNonBlank(repoTag)) {
        throw new Error(
            `${source}: ${CONFIG_KEY.repoTag} must be false or a non-empty string`,
        );
    }
    if (exceedsTagLength(repoTag.trim())) {
        throw new Error(
            `${source}: ${CONFIG_KEY.repoTag} can have at most ${MAX_TAG_LENGTH} characters`,
        );
    }
    return repoTag.trim();
}

/**
 * Reads whether Chrome renders the Mermaid diagrams, which excludes Kroki.
 */
function readMermaid(config, source) {
    const mermaid = config[CONFIG_KEY.mermaid] ?? false;
    if (typeof mermaid !== "boolean") {
        throw new Error(
            `${source}: ${CONFIG_KEY.mermaid} must be true or false`,
        );
    }
    if (mermaid && config[CONFIG_KEY.krokiUrl] !== undefined) {
        throw new Error(
            `${source}: set only one of ${CONFIG_KEY.mermaid} or ${CONFIG_KEY.krokiUrl}`,
        );
    }
    return mermaid;
}

/**
 * Reads the URL of the Kroki server that renders Mermaid diagrams.
 *
 * Diagram paths are appended to the URL, so it cannot have a query or a
 * fragment. Credentials are rejected because fetch refuses URLs with them.
 * Errors leave the value out, since it may hold a secret.
 * @returns {string|undefined} Nothing when diagrams stay code blocks.
 */
function readKrokiUrl(config, source) {
    const value = config[CONFIG_KEY.krokiUrl];
    if (value === undefined) {
        return undefined;
    }

    const url = typeof value === "string" ? URL.parse(value.trim()) : null;
    if (!url || !KROKI_PROTOCOLS.includes(url.protocol)) {
        throw new Error(
            `${source}: ${CONFIG_KEY.krokiUrl} must be an http or https URL`,
        );
    }
    if (url.username || url.password || /[?#]/.test(value)) {
        throw new Error(
            `${source}: ${CONFIG_KEY.krokiUrl} must not contain credentials, a query or a fragment`,
        );
    }
    return value.trim();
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
    const attachments = readGlobs(config, CONFIG_KEY.attachments, source) ?? [];
    const mermaid = readMermaid(config, source);
    const krokiUrl = readKrokiUrl(config, source);
    const targets = readTargets(config.targets, cwd, source);
    return { targets, source, cwd, repoTag, attachments, mermaid, krokiUrl };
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
