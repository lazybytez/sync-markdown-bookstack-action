import {
    checkTrackingInputs,
    hasRepository,
    readTracking,
    TRACKING_TAGS,
} from "./tracking.js";

function singleMatch(matches, kind, name) {
    if (matches.length > 1) {
        throw new Error(
            `Ambiguous ${kind} "${name}": BookStack IDs ${matches.map(({ id }) => id).join(", ")}`,
        );
    }
    return matches[0];
}

function tagValues(entry, name) {
    return (entry.tags ?? [])
        .filter((tag) => tag.name.toLowerCase() === name)
        .map((tag) => tag.value);
}

function rejectDuplicateTracking(entries, kind, item) {
    const broken = entries.find(
        (entry) =>
            readTracking(entry).ambiguous &&
            (tagValues(entry, TRACKING_TAGS.source).includes(item.source) ||
                (item.id !== undefined &&
                    tagValues(entry, TRACKING_TAGS.id).includes(item.id))),
    );
    if (broken) {
        throw new Error(
            `BookStack ${kind} ${broken.id} has duplicate tracking tags`,
        );
    }
}

/**
 * Lists the entries tracked for an item. A stable ID wins over the source
 * path. Without an ID match, a source match counts only if the entry has no
 * other ID, which keeps an existing page when the file gains an ID.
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

/**
 * Returns the entry this repository tracks for an item. Entries that other
 * repositories track for it are reported through `warn` and left alone.
 */
function findTracked({ entries, kind, item, repoTag, warn }) {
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
        for (const entry of candidates) {
            const { repo } = readTracking(entry);
            warn(
                `Leaving BookStack ${kind} ${entry.id} alone: "${item.source}" is tracked there by ${repo ?? "a repository without repo-tag"}`,
            );
        }
    }
    return owned;
}

async function loadTags({ client, kind, endpoint }, entry) {
    if (Array.isArray(entry.tags)) {
        return;
    }
    const details = await client.request("GET", `${endpoint}/${entry.id}`);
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
 */
async function findAdoptable(options) {
    const { entries, kind, item } = options;
    const sameName = entries.filter((entry) => entry.name === item.name);
    for (const entry of sameName) {
        await loadTags(options, entry);
    }
    return singleMatch(
        sameName.filter(
            (entry) => Object.keys(readTracking(entry)).length === 0,
        ),
        kind,
        item.name,
    );
}

/**
 * Finds the page or chapter an item syncs to. That is the entry this
 * repository tracks for it, or else a single untracked entry with the same
 * name.
 * Fails when either lookup is ambiguous.
 * @param {object} options
 * @param {{request: Function}} options.client
 * @param {object[]} options.entries Pages or chapters of the book inventory.
 * @param {"page"|"chapter"} options.kind
 * @param {string} options.endpoint API path of the kind, such as `/pages`.
 * @param {{source: string, name: string, id?: string}} options.item
 * @param {string|false} options.repoTag
 * @param {(message: string) => void} options.warn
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

/**
 * Finds the page of a file before its images are uploaded, so the uploads
 * belong to the page that the sync then updates.
 * @param {object} options
 * @param {{request: Function}} options.client
 * @param {{pages: object[]}} options.inventory From loadBookInventory.
 * @param {{source: string, name: string, id?: string, tags: object[]}} options.page
 * @param {string|false} options.repoTag
 * @param {(message: string) => void} [options.warn]
 * @returns {Promise<{existing?: object, adopted: boolean}>}
 */
export async function findPage({
    client,
    inventory,
    page,
    repoTag,
    warn = () => {},
}) {
    checkTrackingInputs(page);
    return findExisting({
        client,
        entries: inventory.pages,
        kind: "page",
        endpoint: "/pages",
        item: page,
        repoTag,
        warn,
    });
}
