import { lstat, realpath } from "node:fs/promises";
import { relative, sep } from "node:path";
import { isWithin } from "../config/workspace.js";
import { resolveAnchor } from "./anchors.js";
import { isAttachment } from "./asset-files.js";
import {
    DESTINATION,
    markdownDestinations,
    relativeDestination,
    rewriteDestinations,
} from "./markdown-links.js";
import { findTracked } from "./matching.js";
import { ENDPOINTS, KIND } from "./operations.js";

/**
 * Kinds of file or directory a relative link can point to.
 */
const TARGET = Object.freeze({
    page: "page",
    chapter: "chapter",
    book: "book",
    file: "file",
    directory: "directory",
    missing: "missing",
});

/**
 * @typedef {object} RepositoryLocation Where the files of the repository can
 *   be viewed on GitHub.
 * @property {string} serverUrl Such as `https://github.com`.
 * @property {string} repository Such as `owner/repository`.
 * @property {string} ref The branch, tag or commit the run syncs.
 */

/**
 * Returns where GitHub shows the files of the synced repository, from the
 * environment of a GitHub Actions run.
 *
 * A branch or tag is preferred over the commit, so links stay the same from
 * one commit to the next and pages are not updated on every run.
 * @param {Record<string, string|undefined>} env
 * @returns {RepositoryLocation|undefined} Nothing outside GitHub Actions.
 */
export function repositoryLocation(env) {
    const named = ["branch", "tag"].includes(env.GITHUB_REF_TYPE);
    const ref =
        named && env.GITHUB_REF_NAME ? env.GITHUB_REF_NAME : env.GITHUB_SHA;
    if (!env.GITHUB_SERVER_URL || !env.GITHUB_REPOSITORY || !ref) {
        return undefined;
    }
    return {
        serverUrl: env.GITHUB_SERVER_URL.replace(/\/+$/, ""),
        repository: env.GITHUB_REPOSITORY,
        ref,
    };
}

function isPageId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

function fragmentOf(url) {
    const index = url.indexOf("#");
    return index === -1 ? "" : url.slice(index + 1);
}

function encodePath(path) {
    return path.split("/").map(encodeURIComponent).join("/");
}

function isGitMetadata(source) {
    return source
        .split("/")
        .some((segment) => segment.toLowerCase() === ".git");
}

/**
 * Creates the link index of one sync.
 *
 * It knows every page and chapter the sync writes, learns their IDs as the
 * sync goes on and turns relative links into links that work in BookStack.
 * @param {object} options
 * @param {{request: Function}} options.client
 * @param {string} options.baseUrl Base URL of the BookStack installation.
 * @param {string} options.workspace Real path of the workspace.
 * @param {string|false} options.repoTag
 * @param {RepositoryLocation} [options.location]
 * @param {string[]} [options.attachments] Globs of the files uploaded as
 *   attachments, whose links the upload rewrites.
 * @param {import("./target-run.js").TargetRun[]} options.runs Prepared
 *   targets.
 */
export function createLinkIndex(options) {
    const { client, workspace, repoTag, location } = options;
    const attachments = options.attachments ?? [];
    const baseUrl = options.baseUrl.replace(/\/+$/, "");

    /** Syncable pages by absolute file path. */
    const pages = new Map();
    /** Chapter directories and book roots by absolute path. */
    const directories = new Map();
    for (const run of options.runs) {
        for (const page of run.syncablePages([...run.pages.keys()])) {
            pages.set(page.path, { page, run });
        }
        for (const { directory } of run.layout?.chapters ?? []) {
            directories.set(directory, {
                kind: TARGET.chapter,
                run,
                directory,
            });
        }
        if (!run.target.resolvedPath) {
            continue;
        }
        const root = run.target.resolvedPath;
        directories.set(
            root,
            run.target.chapterId === undefined
                ? { kind: TARGET.book, run }
                : { kind: TARGET.chapter, run, directory: root },
        );
    }

    const pageIds = new Map();
    const chapterIds = new Map();
    const pageHtml = new Map();
    const chapterSlugs = new Map();
    const warned = new Set();

    function sourceOf(path) {
        return relative(workspace, path).split(sep).join("/");
    }

    function trackedId(entries, kind, item) {
        try {
            return findTracked({ entries, kind, item, repoTag, warn: () => {} })
                ?.id;
        } catch {
            return undefined;
        }
    }

    function pageIdOf({ page, run }) {
        if (!pageIds.has(page.path) && run.inventory) {
            const id = trackedId(run.inventory.pages, KIND.page, page);
            pageIds.set(page.path, id);
        }
        return pageIds.get(page.path);
    }

    function chapterIdOf({ run, directory }) {
        if (directory === run.target.resolvedPath) {
            return run.target.chapterId;
        }
        if (!chapterIds.has(directory) && run.inventory) {
            const item = { source: sourceOf(directory), name: "" };
            const id = trackedId(run.inventory.chapters, KIND.chapter, item);
            chapterIds.set(directory, id);
        }
        return chapterIds.get(directory);
    }

    function htmlOf(id) {
        if (!pageHtml.has(id)) {
            const html = client
                .request("GET", `${ENDPOINTS.page}/${id}`)
                .then((page) =>
                    typeof page?.html === "string" ? page.html : "",
                )
                .catch(() => "");
            pageHtml.set(id, html);
        }
        return pageHtml.get(id);
    }

    /**
     * Returns the slugs of a chapter and its book, or nothing when BookStack
     * does not return them.
     */
    function chapterSlugsOf(id) {
        if (!chapterSlugs.has(id)) {
            const slugs = client
                .request("GET", `${ENDPOINTS.chapter}/${id}`)
                .then((chapter) =>
                    chapter?.slug && chapter.book_slug ? chapter : undefined,
                )
                .catch(() => undefined);
            chapterSlugs.set(id, slugs);
        }
        return chapterSlugs.get(id);
    }

    /**
     * Reports a link problem once, and only when the final links of the page
     * are built, since earlier ones may still change.
     */
    function warn({ run, report }, message) {
        if (report && !warned.has(message)) {
            warned.add(message);
            run.warn(message);
        }
    }

    /**
     * Finds what a link path points to, following symlinks inside the
     * workspace.
     */
    async function locate(path) {
        let canonical;
        try {
            canonical = await realpath(path);
        } catch (error) {
            if (error.code === "ENOENT" || error.code === "ENOTDIR") {
                return { kind: TARGET.missing };
            }
            throw error;
        }
        if (
            !isWithin(workspace, canonical) ||
            isGitMetadata(sourceOf(canonical))
        ) {
            return { kind: TARGET.missing };
        }

        const page = pages.get(path) ?? pages.get(canonical);
        if (page) {
            return { kind: TARGET.page, ...page };
        }
        const directory = directories.get(path) ?? directories.get(canonical);
        if (directory) {
            return directory;
        }
        const info = await lstat(canonical);
        return {
            kind: info.isDirectory() ? TARGET.directory : TARGET.file,
            source: sourceOf(canonical),
        };
    }

    function repositoryUrl(source, kind, fragment) {
        if (!location) {
            return undefined;
        }
        const view = kind === TARGET.directory ? "tree" : "blob";
        const { serverUrl, repository, ref } = location;
        const url = `${serverUrl}/${repository}/${view}/${encodePath(ref)}/${encodePath(source)}`;
        return fragment ? `${url}#${fragment}` : url;
    }

    async function anchorFor(from, target, id, fragment) {
        const anchor = resolveAnchor(
            target.page.headings,
            await htmlOf(id),
            fragment,
        );
        if (!anchor.found) {
            warn(
                from,
                `${from.page.source}: link to "${target.page.source}#${fragment}" does not match a heading, so it opens the page`,
            );
        }
        return anchor.id;
    }

    async function pageUrl(from, target, fragment) {
        const id = pageIdOf(target);
        if (!isPageId(id)) {
            return repositoryUrl(target.page.source, TARGET.file, fragment);
        }
        const url = `${baseUrl}/link/${id}`;
        const anchor =
            fragment && (await anchorFor(from, target, id, fragment));
        return anchor ? `${url}#${anchor}` : url;
    }

    async function chapterUrl(target) {
        const id = chapterIdOf(target);
        const chapter = isPageId(id) ? await chapterSlugsOf(id) : undefined;
        if (!chapter) {
            return repositoryUrl(sourceOf(target.directory), TARGET.directory);
        }
        return `${baseUrl}/books/${chapter.book_slug}/chapter/${chapter.slug}`;
    }

    function bookUrl({ run }) {
        const slug = run.inventory?.slug;
        if (!slug) {
            return repositoryUrl(
                sourceOf(run.target.resolvedPath),
                TARGET.directory,
            );
        }
        return `${baseUrl}/books/${slug}`;
    }

    /**
     * Returns the link for a fragment of the page itself, such as
     * `#requirements`.
     */
    async function ownAnchor(from, fragment) {
        const id = pageIdOf(from);
        if (!isPageId(id)) {
            return undefined;
        }
        const anchor = await anchorFor(from, from, id, fragment);
        return anchor ? `#${anchor}` : undefined;
    }

    /**
     * Returns the BookStack or GitHub URL for one link, or `undefined` to
     * keep the link as written.
     */
    async function urlFor(from, url) {
        if (url.startsWith("#")) {
            return url.length > 1 ? ownAnchor(from, url.slice(1)) : undefined;
        }
        const path = relativeDestination(from.page.path, url);
        if (!path) {
            return undefined;
        }

        const fragment = fragmentOf(url);
        const target = await locate(path);
        switch (target.kind) {
            case TARGET.page:
                return pageUrl(from, target, fragment);
            case TARGET.chapter:
                return chapterUrl(target);
            case TARGET.book:
                return bookUrl(target);
            case TARGET.missing:
                warn(
                    from,
                    `${from.page.source}: link "${url}" points to no file in the repository`,
                );
                return undefined;
            case TARGET.file:
                return isAttachment(target.source, attachments)
                    ? undefined
                    : repositoryUrl(target.source, target.kind, fragment);
            default:
                return repositoryUrl(target.source, target.kind, fragment);
        }
    }

    return {
        /**
         * Returns the Markdown of a page with its relative links rewritten.
         *
         * Links to synced files lead to their page, chapter or book.
         * Links to other files of the repository lead to GitHub. Links to
         * missing files are kept and reported through the target's warnings
         * when `report` is set.
         * @param {object} page A syncable page.
         * @param {import("./target-run.js").TargetRun} run
         * @param {{report?: boolean}} [options]
         */
        async rewrite(page, run, { report = false } = {}) {
            const from = { page, run, report };
            const replacements = [];
            for (const link of markdownDestinations(
                page.markdown,
                DESTINATION.link,
            )) {
                const url = await urlFor(from, link.url);
                if (url !== undefined && url !== link.url) {
                    replacements.push({ ...link, url });
                }
            }
            return rewriteDestinations(page.markdown, replacements);
        },

        /**
         * Notes the ID of a synced page. A written page gets new HTML, so its
         * cached HTML is dropped.
         * @param {string} path Absolute path of the Markdown file.
         * @param {{status: string, id: number|string}} result
         * @param {boolean} written
         */
        notePage(path, { id }, written) {
            pageIds.set(path, id);
            if (written) {
                pageHtml.delete(id);
            }
        },

        /**
         * Notes the ID of a synced chapter. A written chapter can get a new
         * slug, so its cached slug is dropped.
         * @param {string} directory
         * @param {{status: string, id: number|string}} result
         * @param {boolean} written
         */
        noteChapter(directory, { id }, written) {
            chapterIds.set(directory, id);
            if (written) {
                chapterSlugs.delete(id);
            }
        },
    };
}
