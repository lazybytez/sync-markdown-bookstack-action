import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { isChapterTarget } from "../config/targets.js";
import { isWithin } from "../config/workspace.js";
import { parseYamlMapping } from "../config/yaml.js";
import {
    nameAndPriority,
    normalizeTags,
    optionalText,
    priorityOrDefault,
} from "./metadata.js";
import { ENDPOINTS } from "./operations.js";

const CHAPTER_FILE = "chapter.yaml";
const CHAPTER_KEYS = Object.freeze(["name", "description", "priority", "tags"]);

/**
 * Lists the direct subdirectories of a target, each as an empty chapter.
 * @returns {Promise<Map<string, {directory: string, files: string[]}>>}
 */
async function chapterDirectories(root) {
    const children = await readdir(root, { withFileTypes: true });
    const chapters = new Map();
    for (const child of children) {
        if (child.isDirectory()) {
            const directory = join(root, child.name);
            chapters.set(child.name, { directory, files: [] });
        }
    }
    return chapters;
}

/**
 * Groups selected files into the direct pages and first-level chapters of a
 * target.
 *
 * A chapter target and a single-file target have no chapters. Chapters without
 * files are left out, which also leaves out nested targets, because they own
 * the files below them.
 * @param {{path: string, resolvedPath?: string, files: string[], chapterId?: number}} target
 * @returns {Promise<{files: string[], chapters: {directory: string, files: string[]}[]}>}
 */
export async function planTargetLayout(target) {
    const flat = { files: target.files, chapters: [] };
    if (isChapterTarget(target)) {
        return flat;
    }
    const root = target.resolvedPath ?? (await realpath(target.path));
    if (!(await stat(root)).isDirectory()) {
        return flat;
    }

    const chapters = await chapterDirectories(root);
    const files = [];
    for (const file of target.files) {
        const chapter = chapters.get(relative(root, file).split(sep)[0]);
        if (chapter) {
            chapter.files.push(file);
        } else {
            files.push(file);
        }
    }

    return {
        files,
        chapters: [...chapters.values()]
            .filter((chapter) => chapter.files.length > 0)
            .sort((left, right) =>
                left.directory.localeCompare(right.directory),
            ),
    };
}

/**
 * Reads the chapter metadata file, or returns an empty document when the
 * chapter has none.
 */
async function readChapterYaml(directory, file) {
    let path;
    try {
        path = await realpath(file);
    } catch (error) {
        if (error.code === "ENOENT") {
            return "";
        }
        throw error;
    }

    if (!isWithin(directory, path) || !(await stat(path)).isFile()) {
        throw new Error(
            "chapter metadata must be a regular file inside the chapter directory",
        );
    }
    return readFile(path, "utf8");
}

function optionalDescription(value) {
    if (value !== undefined && typeof value !== "string") {
        throw new Error("description must be a string");
    }
    return value ?? "";
}

/**
 * Reads the optional `chapter.yaml` of a chapter directory. A missing name or
 * priority is derived from the directory name.
 * @param {string} directory
 * @returns {Promise<{name: string, description: string, priority: number, tags: {name: string, value: string}[]}>}
 */
export async function readChapterMetadata(directory) {
    const file = join(directory, CHAPTER_FILE);
    try {
        const yaml = await readChapterYaml(await realpath(directory), file);
        const metadata = parseYamlMapping(yaml, {
            keys: CHAPTER_KEYS,
            name: "metadata",
        });
        const description = optionalDescription(metadata.description);
        const defaults = nameAndPriority(basename(directory));

        return {
            name: optionalText(metadata.name, "name") ?? defaults.name,
            description,
            priority: priorityOrDefault(metadata.priority, defaults.priority),
            tags: normalizeTags(metadata.tags),
        };
    } catch (error) {
        throw new Error(`${file}: ${error.message}`);
    }
}

/**
 * Creates a chapter inside an existing book.
 * @param {{request: Function}} client
 * @param {number} bookId
 * @param {object} metadata Fields of the chapter, such as `name` and `tags`.
 */
export async function createChapter(client, bookId, metadata) {
    return client.request("POST", ENDPOINTS.chapter, {
        body: { ...metadata, book_id: bookId },
    });
}
