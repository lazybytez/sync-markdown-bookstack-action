import { exceedsTagLength, MAX_TAG_LENGTH } from "../bookstack/limits.js";

const NUMBER_PREFIX = /^(?:adr[-_ ])?(\d+)[-_. ]+/i;
const TAG_PAIR_KEYS = Object.freeze(["name", "value"]);
const SCALAR_TYPES = Object.freeze(["string", "number", "boolean"]);

/**
 * Derives a display name and priority from a file stem or directory name.
 *
 * A leading number such as `01-` or `adr-007-` becomes the priority and is
 * dropped from the name.
 * @param {string} name
 */
export function nameAndPriority(name) {
    const prefix = NUMBER_PREFIX.exec(name);
    const title =
        name
            .slice(prefix?.[0].length ?? 0)
            .replace(/[-_]+/g, " ")
            .trim() || name;
    const priority = Number(prefix?.[1] ?? 0);

    return {
        name: title.charAt(0).toUpperCase() + title.slice(1),
        priority: Number.isSafeInteger(priority) ? priority : 0,
    };
}

/**
 * Checks an optional string field and returns it trimmed.
 * @param {unknown} value
 * @param {string} field Name of the field in errors.
 */
export function optionalText(value, field) {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "string" || !value.trim()) {
        throw new Error(`${field} must be a non-empty string`);
    }
    return value.trim();
}

/**
 * Checks an optional priority.
 * @param {unknown} value
 * @param {number} fallback Priority to use when the value is missing.
 */
export function priorityOrDefault(value, fallback) {
    if (value === undefined) {
        return fallback;
    }
    if (!Number.isSafeInteger(value)) {
        throw new Error("priority must be an integer");
    }
    return value;
}

function normalizeTagPair(tag) {
    if (!tag || typeof tag !== "object" || Array.isArray(tag)) {
        throw new Error("each tag must be a name or a name/value pair");
    }
    const unknown = Object.keys(tag).find(
        (key) => !TAG_PAIR_KEYS.includes(key),
    );
    if (unknown !== undefined) {
        throw new Error(`unknown tag key "${unknown}"`);
    }
    if (tag.name === undefined || !SCALAR_TYPES.includes(typeof tag.value)) {
        throw new Error("each tag pair requires a name and a scalar value");
    }

    return {
        name: optionalText(tag.name, "tag name"),
        value: String(tag.value).trim(),
    };
}

function normalizeTag(tag) {
    const normalized =
        typeof tag === "string"
            ? { name: optionalText(tag, "tag name"), value: "" }
            : normalizeTagPair(tag);
    if (
        exceedsTagLength(normalized.name) ||
        exceedsTagLength(normalized.value)
    ) {
        throw new Error(
            `tag names and values can have at most ${MAX_TAG_LENGTH} characters`,
        );
    }
    return normalized;
}

/**
 * Converts user tag names and name/value pairs into BookStack tags.
 * @param {unknown} [tags]
 * @returns {{name: string, value: string}[]}
 */
export function normalizeTags(tags = []) {
    if (!Array.isArray(tags)) {
        throw new Error("tags must be a list");
    }
    return tags.map(normalizeTag);
}
