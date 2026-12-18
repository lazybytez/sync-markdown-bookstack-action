import { parseDocument } from "yaml";

/**
 * Checks whether a value is a plain mapping, not `null` or a list.
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isMapping(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Throws if a mapping has a key outside the allowed ones.
 * @param {Record<string, unknown>} mapping
 * @param {readonly string[]} allowed
 */
export function rejectUnknownKeys(mapping, allowed) {
    const unknown = Object.keys(mapping).find((key) => !allowed.includes(key));
    if (unknown !== undefined) {
        throw new Error(`unknown key ${JSON.stringify(unknown)}`);
    }
}

function toValue(document) {
    try {
        if (document.errors.length > 0) {
            throw document.errors[0];
        }
        return document.toJS();
    } catch (error) {
        throw new Error(`invalid YAML: ${error.message}`);
    }
}

/**
 * Parses a YAML document that must be a mapping with only the allowed keys.
 *
 * An empty document counts as an empty mapping.
 * @param {string} yaml
 * @param {object} options
 * @param {readonly string[]} options.keys Allowed top-level keys.
 * @param {string} options.name Name of the document in errors, such as
 *   `config`.
 * @returns {Record<string, unknown>}
 */
export function parseYamlMapping(yaml, { keys, name }) {
    const document = parseDocument(yaml);
    const value = toValue(document);
    if (document.contents === null) {
        return {};
    }

    if (!isMapping(value)) {
        throw new Error(`${name} must be a mapping`);
    }
    rejectUnknownKeys(value, keys);
    return value;
}
