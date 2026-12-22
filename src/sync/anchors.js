import GithubSlugger from "github-slugger";
import { toString as plainText } from "mdast-util-to-string";

const HTML_HEADING = /<h[1-6]\b([^>]*)>([\s\S]*?)<\/h[1-6]>/gi;
const ID_ATTRIBUTE = /\bid="([^"]*)"/i;
const HTML_TAG = /<[^>]*>/g;
const HTML_ENTITIES = Object.freeze({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    "#39": "'",
    "#039": "'",
    nbsp: " ",
});

/**
 * @typedef {object} HeadingAnchor A heading of a Markdown file as GitHub
 *   links to it.
 * @property {string} slug The anchor GitHub generates for the heading.
 * @property {string} text The plain text of the heading.
 * @property {boolean} removed Whether the heading became the page title and
 *   is not part of the page content.
 */

// The syntax tree keeps the tildes of strikethrough, which HTML does not have.
function normalizeText(text) {
    return text.replaceAll("~~", "").replace(/\s+/g, " ").trim();
}

function decodeEntities(text) {
    return text.replace(/&(#?\w+);/g, (entity, name) =>
        Object.hasOwn(HTML_ENTITIES, name) ? HTML_ENTITIES[name] : entity,
    );
}

function collectHeadings(node, headings) {
    if (node.type === "heading") {
        headings.push(node);
    }
    for (const child of node.children ?? []) {
        collectHeadings(child, headings);
    }
    return headings;
}

/**
 * Lists the headings of a Markdown syntax tree with the anchors GitHub
 * generates for them.
 * @param {import("mdast").Root} tree
 * @param {number} [removedOffset] Start offset of the heading that became the
 *   page title.
 * @returns {HeadingAnchor[]}
 */
export function headingAnchors(tree, removedOffset) {
    const slugger = new GithubSlugger();
    return collectHeadings(tree, []).map((node) => {
        const text = plainText(node, {
            includeHtml: false,
            includeImageAlt: false,
        });
        return {
            slug: slugger.slug(text),
            text: normalizeText(text),
            removed: node.position.start.offset === removedOffset,
        };
    });
}

/**
 * Lists the headings of BookStack page HTML with their IDs, in page order.
 * @param {string} html
 * @returns {{id?: string, text: string}[]}
 */
export function htmlHeadings(html) {
    return [...html.matchAll(HTML_HEADING)].map(([, attributes, inner]) => ({
        id: ID_ATTRIBUTE.exec(attributes)?.[1],
        text: normalizeText(decodeEntities(inner.replace(HTML_TAG, ""))),
    }));
}

function decodeFragment(fragment) {
    try {
        return decodeURIComponent(fragment);
    } catch {
        return fragment;
    }
}

function findAnchor(anchors, fragment) {
    const decoded = decodeFragment(fragment);
    return (
        anchors.find(({ slug }) => slug === decoded) ??
        anchors.find(({ slug }) => slug === decoded.toLowerCase())
    );
}

/**
 * Checks whether the file has a heading for an anchor.
 * @param {HeadingAnchor[]} anchors
 * @param {string} fragment The anchor of the link, without `#`.
 */
export function hasAnchor(anchors, fragment) {
    return findAnchor(anchors, fragment) !== undefined;
}

/**
 * Finds the BookStack heading ID for a GitHub anchor of a page.
 *
 * The heading is matched by its text and by how often the same text came
 * before it, so headings that BookStack renders differently do not shift the
 * others. A heading that became the page title links to the top of the page.
 * @param {HeadingAnchor[]} anchors The headings of the linked file.
 * @param {string} html The HTML of the linked page.
 * @param {string} fragment The anchor of the link, without `#`.
 * @returns {{found: boolean, id?: string}} `found` is false when the file has
 *   no such heading or the page HTML does not contain it.
 */
export function resolveAnchor(anchors, html, fragment) {
    const anchor = findAnchor(anchors, fragment);
    if (!anchor) {
        return { found: false };
    }
    if (anchor.removed) {
        return { found: true };
    }

    const content = anchors.filter(({ removed }) => !removed);
    const occurrence = content
        .slice(0, content.indexOf(anchor))
        .filter(({ text }) => text === anchor.text).length;
    const id = htmlHeadings(html).filter(({ text }) => text === anchor.text)[
        occurrence
    ]?.id;
    return id ? { found: true, id } : { found: false };
}
