import { expect, test } from "vitest";
import { parsePage, validatePageIds } from "./page.js";

test("frontmatter sets the title, priority, ID and tags", () => {
    expect(
        parsePage(
            "docs/01-intro.md",
            "---\nid: intro\ntitle: Start here\npriority: 7\ntags: [{name: audience, value: developers}, reviewed]\n---\n# Outline\n\nHello",
        ),
    ).toEqual({
        id: "intro",
        name: "Start here",
        legacyName: "Outline",
        priority: 7,
        tags: [
            { name: "audience", value: "developers" },
            { name: "reviewed", value: "" },
        ],
        markdown: "# Outline\n\nHello",
        headings: [{ slug: "outline", text: "Outline", removed: false }],
    });
});

test("uses and removes the first H1 when no title is set", () => {
    expect(parsePage("01-intro.md", "\n# Start here\n\nHello")).toMatchObject({
        name: "Start here",
        priority: 1,
        markdown: "Hello",
    });
});

test.each([
    ["01-intro.md", "Intro", 1],
    ["adr-007-caching.md", "Caching", 7],
    ["user_guide.md", "User guide", 0],
])("uses the file name %s when there is no heading", (file, name, priority) => {
    expect(parsePage(file, "Hello")).toMatchObject({
        name,
        priority,
        markdown: "Hello",
    });
});

test("accepts integer IDs and scalar tag values written without quotes", () => {
    const content =
        "---\nid: 42\ntags: [{name: version, value: 2}, {name: draft, value: false}]\n---\nText";
    expect(parsePage("guide.md", content)).toMatchObject({
        id: "42",
        tags: [
            { name: "version", value: "2" },
            { name: "draft", value: "false" },
        ],
    });
});

test("treats empty frontmatter as no metadata", () => {
    expect(parsePage("01-guide.md", "---\n---\nText")).toEqual({
        id: undefined,
        name: "Guide",
        priority: 1,
        tags: [],
        markdown: "Text",
        headings: [],
    });
});

test.each([
    ["an unknown key", "titel: Oops", 'unknown key "titel"'],
    ["a fractional priority", "priority: 1.5", "priority must be an integer"],
    ["an empty title", 'title: " "', "title must be a non-empty string"],
    ["a list as ID", "id: []", "id must be a non-empty string"],
    ["a fractional ID", "id: 1.5", "id must be a non-empty string"],
    ["tags that are not a list", "tags: reviewed", "tags must be a list"],
    [
        "a tag that is a number",
        "tags: [7]",
        "each tag must be a name or a name/value pair",
    ],
    [
        "an unknown tag key",
        "tags: [{name: x, typo: 1}]",
        'unknown tag key "typo"',
    ],
    [
        "a tag pair without a value",
        "tags: [{name: x}]",
        "each tag pair requires a name and a scalar value",
    ],
    [
        "a tag pair with a list value",
        "tags: [{name: x, value: [1]}]",
        "each tag pair requires a name and a scalar value",
    ],
    ["frontmatter that is a list", "- title", "metadata must be a mapping"],
    ["invalid YAML", "title: [", "invalid YAML"],
])("reports %s in the frontmatter", (_label, yaml, message) => {
    expect(() => parsePage("guide.md", `---\n${yaml}\n---\nText`)).toThrow(
        `guide.md: ${message}`,
    );
});

test("reads Windows line endings and a byte order mark", () => {
    const content =
        "\uFEFF---\r\ntitle: Start\r\n---\r\n# Outline\r\n\r\nHello\r\n";
    expect(parsePage("guide.md", content)).toMatchObject({
        name: "Start",
        markdown: "# Outline\n\nHello",
        headings: [{ slug: "outline", text: "Outline", removed: false }],
    });
});

test.each([
    ["no closing line", "---\ntitle: Test"],
    ["a ... closing line", "---\ntitle: Test\n...\nHello"],
    ["only an opening line", "---"],
    ["spaces after the opening line", "---  \ntitle: Test"],
])("reports frontmatter with %s", (_label, content) => {
    expect(() => parsePage("guide.md", content)).toThrow(
        "guide.md: frontmatter has no closing delimiter",
    );
});

test("keeps a thematic break that does not start the file", () => {
    expect(parsePage("guide.md", "Intro\n\n---\n\nHello")).toMatchObject({
        name: "Guide",
        markdown: "Intro\n\n---\n\nHello",
    });
});

test("strips closing hashes from the heading", () => {
    expect(parsePage("guide.md", "# Start here ##\n\nHello")).toMatchObject({
        name: "Start here",
        markdown: "Hello",
    });
});

test.each([
    ["an indented code block", "    # Not a heading\n\nHello"],
    ["a heading without a space", "#hashtag\n\nHello"],
    ["an unclosed code fence", "```\n# Example\n\nHello"],
    ["a fence closed by the other marker", "```\n# Example\n~~~\n# Still code"],
    [
        "a fence closed by a shorter marker",
        "````\n# Example\n```\n# Still code",
    ],
])("falls back to the file name after %s", (_label, content) => {
    expect(parsePage("user-guide.md", content)).toMatchObject({
        name: "User guide",
        markdown: content,
    });
});

test("names both files that use the same ID", () => {
    expect(() =>
        validatePageIds([
            { file: "a.md", id: "guide" },
            { file: "b.md", id: "guide" },
        ]),
    ).toThrow(/guide.*a\.md.*b\.md/);
    expect(() =>
        validatePageIds([{ file: "a.md" }, { file: "b.md", id: "guide" }]),
    ).not.toThrow();
});

test("normalizes line endings and a byte order mark without frontmatter", () => {
    expect(
        parsePage("guide.md", "\uFEFF# Start\r\n\r\nOne\rTwo\r\n"),
    ).toMatchObject({
        name: "Start",
        markdown: "One\nTwo",
    });
});

test("ignores headings inside code fences", () => {
    const content = "~~~md\n# Example\n~~~\n# Real heading\n\nHello";
    expect(parsePage("guide.md", content)).toMatchObject({
        name: "Real heading",
        markdown: "~~~md\n# Example\n~~~\n\nHello",
    });
});

test("uses a setext H1 as the title", () => {
    expect(
        parsePage("guide.md", "Start\nhere\n==========\n\nHello"),
    ).toMatchObject({ name: "Start here", markdown: "Hello" });
});

test("uses the plain text of a heading with inline Markdown", () => {
    expect(
        parsePage(
            "guide.md",
            "# The *quick* `fox` <br> [docs](https://example.com)\n\nHello",
        ),
    ).toMatchObject({ name: "The quick fox docs", markdown: "Hello" });
});

test.each([
    ["an HTML comment", "<!--\n# Draft\n-->"],
    ["a block quote", "> # Quote"],
    ["a list item", "- # Item"],
    ["an empty heading", "#"],
    ["a level 2 heading", "## Section"],
])("skips a heading in %s", (_label, block) => {
    expect(parsePage("guide.md", `${block}\n\n# Real\n\nHello`)).toMatchObject({
        name: "Real",
        markdown: `${block}\n\nHello`,
    });
});

test("keeps the blocks around a removed heading apart", () => {
    expect(
        parsePage("guide.md", "Intro\n# Start here\nHello\n\n\n# Later"),
    ).toMatchObject({
        name: "Start here",
        markdown: "Intro\n\nHello\n\n\n# Later",
    });
});

test.each([
    ["the last line", "Intro\n\n# Start here", "Intro"],
    ["an indented last line", "Intro\n\n   # Start here   ", "Intro"],
    ["the only line", "# Start here", ""],
])("removes a heading on %s", (_label, content, markdown) => {
    expect(parsePage("guide.md", content)).toMatchObject({
        name: "Start here",
        markdown,
    });
});

test("drops blank lines between the frontmatter and the content", () => {
    expect(
        parsePage("guide.md", "---\ntitle: Start\n---\n\n \t\nHello\n\n"),
    ).toMatchObject({ name: "Start", markdown: "Hello" });
});

test("takes the H1 after frontmatter without a title", () => {
    expect(
        parsePage("guide.md", "---\nid: guide\n---\n# Start here\n\nHello"),
    ).toMatchObject({ id: "guide", name: "Start here", markdown: "Hello" });
});

test("keeps the name version 1 gave a heading with inline Markdown", () => {
    expect(parsePage("guide.md", "# Using `task` *now*\n\nText")).toMatchObject(
        {
            name: "Using task now",
            legacyName: "Using `task` *now*",
        },
    );
    expect(parsePage("guide.md", "# Plain\n\nText").legacyName).toBeUndefined();
});

test("lists the heading anchors and marks the heading used as title", () => {
    const { headings } = parsePage(
        "guide.md",
        "## Before\n\n# Guide\n\n## Setup & Run\n\n> ## Quoted\n\n## Setup & Run",
    );

    expect(headings).toEqual([
        { slug: "before", text: "Before", removed: false },
        { slug: "guide", text: "Guide", removed: true },
        { slug: "setup--run", text: "Setup & Run", removed: false },
        { slug: "quoted", text: "Quoted", removed: false },
        { slug: "setup--run-1", text: "Setup & Run", removed: false },
    ]);
});
