import { expect, test } from "vitest";
import {
    nameAndPriority,
    normalizeTags,
    optionalText,
    parseMetadata,
    priorityOrDefault,
} from "./metadata.js";

test.each([
    ["01-intro", "Intro", 1],
    ["adr-007-caching", "Caching", 7],
    ["ADR_12 Decision", "Decision", 12],
    ["2024-roadmap", "Roadmap", 2024],
    ["03.getting-started", "Getting started", 3],
    ["user_guide", "User guide", 0],
    ["adr-guide", "Adr guide", 0],
    ["007", "007", 0],
    ["01_", "01_", 1],
    ["99999999999999999999-archive", "Archive", 0],
])("derives %s as %s with priority %i", (input, name, priority) => {
    expect(nameAndPriority(input)).toEqual({ name, priority });
});

test.each([
    ["an empty document", ""],
    ["a document with only comments", "# nothing set yet"],
])("reads %s as no metadata", (_label, yaml) => {
    expect(parseMetadata(yaml, ["title"])).toEqual({});
});

test("returns the fields allowed by the caller", () => {
    expect(
        parseMetadata("name: Ops\npriority: 2", ["name", "priority"]),
    ).toEqual({ name: "Ops", priority: 2 });
    expect(() => parseMetadata("name: Ops", ["title"])).toThrow(
        'unknown key "name"',
    );
});

test.each([
    ["an explicit null", "null", "metadata must be a mapping"],
    ["a scalar", "Operations", "metadata must be a mapping"],
    ["a second document", "name: a\n---\nname: b", "invalid YAML"],
])("rejects %s", (_label, yaml, message) => {
    expect(() => parseMetadata(yaml, ["name"])).toThrow(message);
});

test("trims text and rejects values that are not text", () => {
    expect(optionalText("  Start here ", "title")).toBe("Start here");
    expect(optionalText(undefined, "title")).toBeUndefined();
    for (const value of ["", "\t", 7, null]) {
        expect(() => optionalText(value, "title")).toThrow(
            "title must be a non-empty string",
        );
    }
});

test("uses the fallback only when no priority is set", () => {
    expect(priorityOrDefault(undefined, 4)).toBe(4);
    expect(priorityOrDefault(0, 4)).toBe(0);
    expect(priorityOrDefault(-2, 4)).toBe(-2);
    for (const value of ["3", null, 2 ** 53]) {
        expect(() => priorityOrDefault(value, 4)).toThrow(
            "priority must be an integer",
        );
    }
});

test("trims tag names and values and keeps the order of the tags", () => {
    expect(
        normalizeTags([" reviewed ", { name: " team ", value: " docs " }]),
    ).toEqual([
        { name: "reviewed", value: "" },
        { name: "team", value: "docs" },
    ]);
    expect(normalizeTags()).toEqual([]);
});

test.each([
    ["an empty tag name", [" "], "tag name must be a non-empty string"],
    [
        "a pair with an empty name",
        [{ name: "", value: "x" }],
        "tag name must be a non-empty string",
    ],
    [
        "a pair without a name",
        [{ value: "x" }],
        "each tag pair requires a name and a scalar value",
    ],
    [
        "a pair with a null value",
        [{ name: "x", value: null }],
        "each tag pair requires a name and a scalar value",
    ],
    ["a null tag", [null], "each tag must be a name or a name/value pair"],
    ["a list as tag", [["x"]], "each tag must be a name or a name/value pair"],
])("rejects %s", (_label, tags, message) => {
    expect(() => normalizeTags(tags)).toThrow(message);
});
