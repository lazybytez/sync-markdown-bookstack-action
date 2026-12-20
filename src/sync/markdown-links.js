import { dirname, isAbsolute, resolve } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toMarkdown } from "mdast-util-to-markdown";

/**
 * Kinds of destination in a Markdown document, named after their syntax tree
 * nodes.
 */
export const DESTINATION = Object.freeze({
    link: "link",
    image: "image",
});

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const WINDOWS_DRIVE = /^[a-z]:/i;

function walk(node, visit) {
    visit(node);
    for (const child of node.children ?? []) {
        walk(child, visit);
    }
}

/**
 * @typedef {object} Destination
 * @property {number} start Offset of the link or image in the Markdown.
 * @property {number} end Offset after the link or image.
 * @property {string} url The destination, resolved through its definition
 *   for a reference such as `![Alt][label]`.
 * @property {object} node The syntax tree node, written as an inline link or
 *   image when it is rewritten.
 */

/**
 * Finds the links or images of a Markdown document.
 *
 * Text that only looks like a link, such as code, is skipped. A reference
 * uses the first definition of its label.
 * @param {string} markdown
 * @param {string} kind A `DESTINATION`.
 * @returns {Destination[]}
 */
export function markdownDestinations(markdown, kind) {
    const root = fromMarkdown(markdown);
    const definitions = new Map();
    walk(root, (node) => {
        if (node.type === "definition" && !definitions.has(node.identifier)) {
            definitions.set(node.identifier, node);
        }
    });

    const destinations = [];
    walk(root, (node) => {
        const target =
            node.type === kind
                ? node
                : node.type === `${kind}Reference`
                  ? definitions.get(node.identifier)
                  : undefined;
        if (target) {
            destinations.push({
                start: node.position.start.offset,
                end: node.position.end.offset,
                url: target.url,
                node: { ...node, type: kind, title: target.title },
            });
        }
    });
    return destinations;
}

/**
 * Replaces the URLs of the given destinations and keeps the rest as written.
 *
 * A rewritten reference becomes inline, so other references to the same
 * definition keep their URL.
 * @param {string} markdown
 * @param {(Destination & {url: string})[]} replacements Destinations from
 *   markdownDestinations with their new URL.
 */
export function rewriteDestinations(markdown, replacements) {
    const lastFirst = [...replacements].sort((a, b) => b.start - a.start);
    let result = markdown;
    for (const { start, end, node, url } of lastFirst) {
        const replacement = toMarkdown({
            type: "root",
            children: [{ type: "paragraph", children: [{ ...node, url }] }],
        }).trimEnd();
        result = result.slice(0, start) + replacement + result.slice(end);
    }
    return result;
}

/**
 * Resolves a relative Markdown URL to a path next to the Markdown file.
 *
 * Returns `undefined` for URLs with a scheme and for anything that decodes
 * to an absolute, Windows or NUL path.
 * @param {string} file Absolute path of the Markdown file.
 * @param {string} url
 * @returns {string|undefined}
 */
export function relativeDestination(file, url) {
    const raw = url.split(/[?#]/, 1)[0];
    if (!raw || URL_SCHEME.test(raw)) {
        return undefined;
    }
    let path;
    try {
        path = decodeURIComponent(raw);
    } catch {
        return undefined;
    }
    if (
        WINDOWS_DRIVE.test(path) ||
        isAbsolute(path) ||
        path.includes("\\") ||
        path.includes("\0")
    ) {
        return undefined;
    }
    return resolve(dirname(file), path);
}
