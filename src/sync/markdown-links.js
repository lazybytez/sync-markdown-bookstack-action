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

// The syntax tree does not know tables, where a bare pipe would end the cell.
const ESCAPED_IN_TABLES = [{ character: "|" }];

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

function isInside(inner, outer) {
    return (
        inner !== outer && inner.start >= outer.start && inner.end <= outer.end
    );
}

/**
 * Returns a copy of a node whose descendants take the new URLs of the nested
 * replacements, which are matched by their position.
 */
function withNestedUrls(node, nested) {
    const byStart = new Map(nested.map((entry) => [entry.start, entry]));
    const copy = (child) => {
        const replacement = byStart.get(child.position?.start.offset);
        if (replacement) {
            return { ...replacement.node, url: replacement.url };
        }
        return child.children
            ? { ...child, children: child.children.map(copy) }
            : child;
    };
    return { ...node, children: node.children?.map(copy) };
}

/**
 * Finds the fenced code blocks of a language, such as `mermaid`, as image
 * destinations without a URL, so rewriteDestinations can replace each block
 * with an image.
 * @param {string} markdown
 * @param {string} language Compared case-insensitively.
 * @param {string} alt Alternative text of the images.
 * @returns {(Destination & {code: string})[]}
 */
export function codeBlocks(markdown, language, alt) {
    const blocks = [];
    walk(fromMarkdown(markdown), (node) => {
        if (node.type === "code" && node.lang?.toLowerCase() === language) {
            blocks.push({
                start: node.position.start.offset,
                end: node.position.end.offset,
                url: "",
                code: node.value,
                node: { type: DESTINATION.image, alt, url: "" },
            });
        }
    });
    return blocks;
}

/**
 * Replaces the URLs of the given destinations and keeps the rest as written.
 *
 * A rewritten reference becomes inline, so other references to the same
 * definition keep their URL. A destination inside another one, such as an
 * image inside a link, is rewritten as part of the outer one.
 * @param {string} markdown
 * @param {(Destination & {url: string})[]} replacements Destinations from
 *   markdownDestinations with their new URL.
 */
export function rewriteDestinations(markdown, replacements) {
    const outermost = replacements.filter(
        (entry) => !replacements.some((other) => isInside(entry, other)),
    );
    const lastFirst = outermost.sort((a, b) => b.start - a.start);

    let result = markdown;
    for (const entry of lastFirst) {
        const nested = replacements.filter((other) => isInside(other, entry));
        const node = withNestedUrls({ ...entry.node, url: entry.url }, nested);
        const replacement = toMarkdown(
            {
                type: "root",
                children: [{ type: "paragraph", children: [node] }],
            },
            { unsafe: ESCAPED_IN_TABLES },
        ).trimEnd();
        result =
            result.slice(0, entry.start) +
            replacement +
            result.slice(entry.end);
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
