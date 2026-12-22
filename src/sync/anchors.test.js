import { expect, test } from "vitest";
import { htmlHeadings, resolveAnchor } from "./anchors.js";
import { parsePage } from "./page.js";

// HTML as BookStack renders it, with the IDs it generates.
const html = [
    '<h2 id="bkmrk-requirements">Requirements</h2>',
    '<p id="bkmrk-text">text</p>',
    '<h2 id="bkmrk-setup-%26-run-now">Setup &amp; Run <em>now</em></h2>',
    '<h2 id="bkmrk-requirements-1">Requirements</h2>',
    '<h3 id="bkmrk-code-x-and-link">Code <code>x</code> and <a href="http://e.com">link</a></h3>',
].join("\n");
const { headings } = parsePage(
    "guide.md",
    "# Guide\n\n## Requirements\n\ntext\n\n## Setup & Run *now*\n\n## Requirements\n\n### Code `x` and [link](http://e.com)",
);

test("reads the heading IDs and plain text of BookStack HTML", () => {
    expect(htmlHeadings(html)).toEqual([
        { id: "bkmrk-requirements", text: "Requirements" },
        { id: "bkmrk-setup-%26-run-now", text: "Setup & Run now" },
        { id: "bkmrk-requirements-1", text: "Requirements" },
        { id: "bkmrk-code-x-and-link", text: "Code x and link" },
    ]);
});

test.each([
    ["requirements", "bkmrk-requirements"],
    ["requirements-1", "bkmrk-requirements-1"],
    ["setup--run-now", "bkmrk-setup-%26-run-now"],
    ["code-x-and-link", "bkmrk-code-x-and-link"],
    ["Requirements", "bkmrk-requirements"],
])("maps the GitHub anchor %s to %s", (fragment, id) => {
    expect(resolveAnchor(headings, html, fragment)).toEqual({
        found: true,
        id,
    });
});

test("links the heading used as page title to the top of the page", () => {
    expect(resolveAnchor(headings, html, "guide")).toEqual({ found: true });
});

test.each([
    ["a heading the file does not have", "missing", html],
    ["a heading the page HTML does not have", "requirements", "<p>x</p>"],
    ["a heading without an ID", "requirements", "<h2>Requirements</h2>"],
])("does not find %s", (_label, fragment, pageHtml) => {
    expect(resolveAnchor(headings, pageHtml, fragment)).toEqual({
        found: false,
    });
});

test("ignores HTML tags in a heading, as GitHub and BookStack do", () => {
    const page = parsePage(
        "guide.md",
        '# Guide\n\n## <a name="old"></a>Press <kbd>K</kbd>',
    );
    const pageHtml =
        '<h2 id="bkmrk-press-k"><a name="old"></a>Press <kbd>K</kbd></h2>';

    expect(resolveAnchor(page.headings, pageHtml, "press-k")).toEqual({
        found: true,
        id: "bkmrk-press-k",
    });
});

test("matches a heading with strikethrough", () => {
    const page = parsePage("guide.md", "# Guide\n\n## ~~Old~~ way");
    const pageHtml = '<h2 id="bkmrk-old-way"><del>Old</del> way</h2>';

    expect(resolveAnchor(page.headings, pageHtml, "old-way")).toEqual({
        found: true,
        id: "bkmrk-old-way",
    });
});
