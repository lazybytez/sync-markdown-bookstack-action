import { ENDPOINTS } from "./operations.js";
import { hasRepository, readTracking, TRACKING_TAGS } from "./tracking.js";

function singleMatch(matches, kind, name) {
    if (matches.length > 1) {
        const ids = matches.map(({ id }) => id).join(", ");
        throw new Error(`Ambiguous ${kind} "${name}": BookStack IDs ${ids}`);
    }
    return matches[0];
}

function tagValues(entry, name) {
    return (entry.tags ?? [])
        .filter((tag) => tag.name.toLowerCase() === name)
        .map((tag) => tag.value);
}

/**
 * Checks whether any tag of an entry names the item's source or stable ID,
 * including tags that appear more than once.
 */
function mentionsItem(entry, item) {
    if (tagValues(entry, TRACKING_TAGS.source).includes(item.source)) {
        return true;
    }
    return (
        item.id !== undefined &&
        tagValues(entry, TRACKING_TAGS.id).includes(item.id)
    );
}

/**
 * Fails when an entry for the item carries a tracking tag twice, because it is
 * unclear which repository owns it.
 */
function rejectDuplicateTracking(entries, kind, item) {
    const broken = entries.find(
        (entry) => readTracking(entry).ambiguous && mentionsItem(entry, item),
    );
    if (broken) {
        throw new Error(
            `BookStack ${kind} ${broken.id} has duplicate tracking tags`,
        );
    }
}

/**
 * Lists the entries tracked for an item.
 *
 * A stable ID wins over the source path. Without an ID match, a source match
 * counts only if the entry has no other ID, which keeps an existing page when
 * the file gains an ID.
 */
function trackedCandidates(entries, item) {
    const byId =
        item.id === undefined
            ? []
            : entries.filter((entry) => readTracking(entry).id === item.id);
    if (byId.length > 0) {
        return byId;
    }

    return entries.filter((entry) => {
        const tracking = readTracking(entry);
        return (
            tracking.source === item.source &&
            (item.id === undefined || tracking.id === undefined)
        );
    });
}

function warnAboutOtherOwners(candidates, { kind, item, warn }) {
    for (const entry of candidates) {
        const owner =
            readTracking(entry).repo ?? "a repository without repo-tag";
        warn(
            `Leaving BookStack ${kind} ${entry.id} alone: "${item.source}" is tracked there by ${owner}`,
        );
    }
}

/**
 * Returns the entry this repository tracks for an item. Entries that other
 * repositories track for it are reported through `warn` and left alone.
 * @param {object} options
 * @param {object[]} options.entries Pages or chapters of the book inventory.
 * @param {string} options.kind `KIND.page` or `KIND.chapter`.
 * @param {{source: string, name: string, id?: string}} options.item
 * @param {string|false} options.repoTag
 * @param {(message: string) => void} options.warn
 * @returns {object|undefined}
 */
export function findTracked(options) {
    const { entries, kind, item, repoTag } = options;
    rejectDuplicateTracking(entries, kind, item);

    const candidates = trackedCandidates(entries, item);
    const owned = singleMatch(
        candidates.filter((entry) =>
            hasRepository(readTracking(entry), repoTag),
        ),
        kind,
        item.name,
    );
    if (!owned) {
        warnAboutOtherOwners(candidates, options);
    }
    return owned;
}

/**
 * Loads the tags of an entry that the inventory listed without them.
 */
async function loadTags({ client, kind }, entry) {
    if (Array.isArray(entry.tags)) {
        return;
    }

    const details = await client.request(
        "GET",
        `${ENDPOINTS[kind]}/${entry.id}`,
    );
    if (!Array.isArray(details?.tags)) {
        throw new Error(
            `BookStack ${kind} ${entry.id} did not return its tags`,
        );
    }
    entry.tags = details.tags;
}

/**
 * Returns the single entry with the item's name and no tracking tags, such as
 * a page created by v1. Entries without tags in the inventory are fetched to
 * be sure they are untracked.
 *
 * The name version 1 gave a page counts as well. With `adoptWithin`, only
 * pages of that chapter count, so a chapter target never takes over a page
 * from elsewhere in the book.
 */
async function findAdoptable(options) {
    const { entries, kind, item, adoptWithin } = options;
    const names = [item.name, item.legacyName].filter(Boolean);
    const sameName = entries.filter(
        (entry) =>
            names.includes(entry.name) &&
            (adoptWithin === undefined || entry.chapter_id === adoptWithin),
    );
    for (const entry of sameName) {
        await loadTags(options, entry);
    }

    const untracked = sameName.filter(
        (entry) => Object.keys(readTracking(entry)).length === 0,
    );
    return singleMatch(untracked, kind, item.name);
}

/**
 * Finds the page or chapter an item syncs to.
 *
 * That is the entry this repository tracks for it, or else a single untracked
 * entry with the same name. Fails when either lookup is ambiguous.
 * @param {object} options
 * @param {{request: Function}} options.client
 * @param {object[]} options.entries Pages or chapters of the book inventory.
 * @param {string} options.kind `KIND.page` or `KIND.chapter`.
 * @param {{source: string, name: string, legacyName?: string, id?: string}} options.item
 * @param {string|false} options.repoTag
 * @param {(message: string) => void} options.warn
 * @param {number} [options.adoptWithin] Chapter that untracked pages must be
 *   in to be taken over.
 * @returns {Promise<{existing?: object, adopted: boolean}>}
 */
export async function findExisting(options) {
    const owned = findTracked(options);
    if (owned) {
        return { existing: owned, adopted: false };
    }

    const adoptable = await findAdoptable(options);
    return { existing: adoptable, adopted: adoptable !== undefined };
}
