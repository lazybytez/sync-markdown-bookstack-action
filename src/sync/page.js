import { basename, extname } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { toString as plainText } from "mdast-util-to-string";
import { frontmatter } from "micromark-extension-frontmatter";
import { parseYamlMapping } from "../config/yaml.js";
import { headingAnchors } from "./anchors.js";
import {
    nameAndPriority,
    normalizeTags,
    optionalText,
    priorityOrDefault,
} from "./metadata.js";

const FRONTMATTER_KEYS = Object.freeze(["id", "title", "priority", "tags"]);
const LEADING_BLANK_LINES = /^(?:[ \t]*\n)+/;
const OPENING_FENCE = /^---[ \t]*(?:\n|$)/;
const V1_HEADING = /^# (.*)$/m;

function optionalId(value) {
    return Number.isSafeInteger(value)
        ? String(value)
        : optionalText(value, "id");
}

/**
 * Reads the YAML frontmatter node and returns where the content after it starts.
 * @param {import("mdast").Root} tree
 * @param {string} markdown
 */
function readFrontmatter(tree, markdown) {
    const [first] = tree.children;
    if (first?.type === "yaml") {
        return {
            metadata: parseYamlMapping(first.value, {
                keys: FRONTMATTER_KEYS,
                name: "metadata",
            }),
            start: first.position.end.offset,
        };
    }
    if (OPENING_FENCE.test(markdown)) {
        throw new Error("frontmatter has no closing delimiter");
    }
    return { metadata: {}, start: 0 };
}

/**
 * Finds the first top-level H1 with text and returns its plain text and range.
 * @param {import("mdast").Root} tree
 */
function firstHeading(tree) {
    for (const node of tree.children) {
        if (node.type !== "heading" || node.depth !== 1) {
            continue;
        }
        const name = plainText(node, { includeHtml: false })
            .replace(/\s+/g, " ")
            .trim();
        if (name) {
            return { name, ...node.position };
        }
    }
    return undefined;
}

/**
 * Returns the content after the frontmatter without the heading. The blocks
 * around the heading stay separated by a blank line, so a removed heading
 * never merges two paragraphs.
 * @param {string} markdown
 * @param {number} start
 * @param {ReturnType<typeof firstHeading>} heading
 */
function pageContent(markdown, start, heading) {
    if (!heading) {
        return markdown.slice(start);
    }
    const before = markdown.slice(start, heading.start.offset).trimEnd();
    const after = markdown
        .slice(heading.end.offset)
        .replace(LEADING_BLANK_LINES, "");
    return `${before}\n\n${after}`;
}

/**
 * Returns the name that version 1 gave the page, when it differs from the
 * current one. Version 1 used the raw text of the first `# ` line, with any
 * inline Markdown, so pages it created can still be taken over by that name.
 * @param {string} markdown
 * @param {string} name
 */
function legacyNameOf(markdown, name) {
    const legacy = V1_HEADING.exec(markdown)?.[1].trim();
    return legacy && legacy !== name ? legacy : undefined;
}

/**
 * Reads page metadata and content from Markdown. Line endings become `\n` and
 * a byte order mark is dropped, so the content hash does not depend on the
 * checkout.
 *
 * `headings` lists the anchors that links from other files can point to.
 * @param {string} file
 * @param {string} content
 */
export function parsePage(file, content) {
    try {
        const markdown = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
        const tree = fromMarkdown(markdown, {
            extensions: [frontmatter()],
            mdastExtensions: [frontmatterFromMarkdown()],
        });
        const { metadata, start } = readFrontmatter(tree, markdown);
        const title = optionalText(metadata.title, "title");
        const heading = title === undefined ? firstHeading(tree) : undefined;
        const fallback = nameAndPriority(basename(file, extname(file)));
        const name = title ?? heading?.name ?? fallback.name;
        return {
            id: optionalId(metadata.id),
            name,
            legacyName: legacyNameOf(markdown, name),
            priority: priorityOrDefault(metadata.priority, fallback.priority),
            tags: normalizeTags(metadata.tags),
            markdown: pageContent(markdown, start, heading)
                .replace(LEADING_BLANK_LINES, "")
                .trimEnd(),
            headings: headingAnchors(tree, heading?.start.offset),
        };
    } catch (error) {
        throw new Error(`${file}: ${error.message}`);
    }
}

/**
 * Rejects reuse of a stable page ID, naming both files.
 * @param {{file: string, id?: string}[]} pages
 * @param {(error: Error, entries: object[]) => void} [onDuplicate]
 */
export function validatePageIds(
    pages,
    onDuplicate = (error) => {
        throw error;
    },
) {
    const seen = new Map();
    for (const page of pages) {
        if (page.id === undefined) {
            continue;
        }
        const group = seen.get(page.id) ?? [];
        group.push(page);
        seen.set(page.id, group);
    }
    for (const [id, entries] of seen) {
        if (entries.length > 1) {
            const files = entries
                .map(({ file }) => JSON.stringify(file))
                .join(", ");
            onDuplicate(
                new Error(`Duplicate page id "${id}" in ${files}`),
                entries,
            );
        }
    }
}
