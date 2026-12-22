import { expect, test } from "vitest";
import {
    markdownDestinations,
    relativeDestination,
    rewriteDestinations,
} from "./markdown-links.js";

const file = "/repo/docs/guide.md";

test("uses the first definition of a label", () => {
    const [image] = markdownDestinations(
        "![Shot][a]\n\n[a]: first.png\n[a]: second.png",
        "image",
    );

    expect(image.url).toBe("first.png");
});

test("rewrites several destinations without shifting the others", () => {
    const markdown = "![A](a.png) and ![B](b.png)";
    const replacements = markdownDestinations(markdown, "image").map(
        (destination, index) => ({ ...destination, url: `https://x/${index}` }),
    );

    expect(rewriteDestinations(markdown, replacements)).toBe(
        "![A](https://x/0) and ![B](https://x/1)",
    );
});

test.each([
    ["a sibling file", "img/a.png", "/repo/docs/img/a.png"],
    ["a parent directory", "../assets/a.png", "/repo/assets/a.png"],
    ["a query and a fragment", "img/a.png?raw=1#top", "/repo/docs/img/a.png"],
    ["percent escapes", "img/my%20shot.png", "/repo/docs/img/my shot.png"],
])("resolves %s", (_label, url, path) => {
    expect(relativeDestination(file, url)).toBe(path);
});

test.each([
    ["a URL with a scheme", "https://example.com/a.png"],
    ["a root-relative URL", "/img/a.png"],
    ["only a fragment", "#top"],
    ["an encoded absolute path", "%2Fetc%2Fa.png"],
    ["an encoded Windows drive", "C%3A/a.png"],
    ["a backslash", "img%5Ca.png"],
    ["a NUL character", "img/a%00.png"],
    ["a broken escape", "img/%E0%A4%A.png"],
])("ignores %s", (_label, url) => {
    expect(relativeDestination(file, url)).toBeUndefined();
});

test.each([
    [
        "an image inside a link",
        "[![Preview](shot.png)](spec.pdf) after",
        "[![Preview](https://x/image)](https://x/link) after",
    ],
    [
        "a reference image inside a link",
        "[![Preview][shot]](spec.pdf)\n\n[shot]: shot.png",
        "[![Preview](https://x/image)](https://x/link)\n\n[shot]: shot.png",
    ],
])("rewrites %s once, with both new URLs", (_label, markdown, expected) => {
    const replacements = [
        ...markdownDestinations(markdown, "link").map((link) => ({
            ...link,
            url: "https://x/link",
        })),
        ...markdownDestinations(markdown, "image").map((image) => ({
            ...image,
            url: "https://x/image",
        })),
    ];

    expect(rewriteDestinations(markdown, replacements)).toBe(expected);
});

test("rewrites an image inside a link that keeps its URL", () => {
    const markdown = "[![Preview](shot.png)](https://example.com)";
    const replacements = markdownDestinations(markdown, "image").map(
        (image) => ({ ...image, url: "https://x/image" }),
    );

    expect(rewriteDestinations(markdown, replacements)).toBe(
        "[![Preview](https://x/image)](https://example.com)",
    );
});

test.each([
    ["link", "| [a \\| b](guide.md) | c |", "| [a \\| b](https://x/new) | c |"],
    ["image", "| ![a \\| b](a.png) | c |", "| ![a \\| b](https://x/new) | c |"],
])(
    "keeps an escaped pipe in a %s, so its table row stays intact",
    (kind, markdown, expected) => {
        const replacements = markdownDestinations(markdown, kind).map(
            (entry) => ({
                ...entry,
                url: "https://x/new",
            }),
        );

        expect(rewriteDestinations(markdown, replacements)).toBe(expected);
    },
);
