import { expect, test } from "vitest";
import {
    isAttachment,
    isAttachmentExtension,
    mentionsUrl,
} from "./asset-formats.js";

test.each([
    ["the URL followed by a parenthesis", "[x](https://b/attachments/1)", true],
    ["the URL followed by a quote", '<a href="https://b/attachments/1">', true],
    ["a longer URL", "[x](https://b/attachments/12)", false],
    ["another URL", "[x](https://b/attachments/2)", false],
])("finds a link in %s", (_label, text, expected) => {
    expect(mentionsUrl(text, "https://b/attachments/1")).toBe(expected);
});

test.each([
    ["", true],
    ["pdf", true],
    ["abcdefgh", true],
    ["abcdefghi", false],
    ["tar.gz", false],
])("accepts %j as attachment extension: %s", (extension, expected) => {
    expect(isAttachmentExtension(extension)).toBe(expected);
});

test("matches attachment globs against repository paths with dot files", () => {
    expect(isAttachment("docs/.hidden/spec.pdf", ["**/*.pdf"])).toBe(true);
    expect(isAttachment("docs/spec.txt", ["**/*.pdf"])).toBe(false);
});
