/**
 * Longest tag name or value that BookStack stores, in characters. BookStack
 * cuts longer ones without an error.
 */
export const MAX_TAG_LENGTH = 191;

/**
 * Checks whether BookStack would cut a tag name or value.
 * @param {string} text
 */
export function exceedsTagLength(text) {
    return [...text].length > MAX_TAG_LENGTH;
}
