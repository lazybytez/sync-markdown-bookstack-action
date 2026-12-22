import { isAbsolute, relative, sep } from "node:path";

const MISSING_PATH_CODES = Object.freeze(["ENOENT", "ENOTDIR"]);

/**
 * Checks whether an absolute path is the root or a descendant of it.
 *
 * @param {string} root
 * @param {string} file
 */
export function isWithin(root, file) {
    const path = relative(root, file);
    return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/**
 * Checks whether a relative path lies in Git metadata, in any `.git`
 * directory or file and in any letter case.
 * @param {string} path Relative to the workspace or a target, with `/` or the
 *   platform separator.
 */
export function isGitMetadata(path) {
    return path
        .split(/[\\/]/)
        .some((segment) => segment.toLowerCase() === ".git");
}

/**
 * Checks whether a file system error means that the path does not exist.
 * @param {{code?: string}} error
 */
export function isMissingPath(error) {
    return MISSING_PATH_CODES.includes(error.code);
}
