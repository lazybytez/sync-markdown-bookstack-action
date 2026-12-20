import { expect, test } from "vitest";
import {
    nameAndPriority,
    normalizeTags,
    optionalText,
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

test.each([
    ["a tag name", ["n".repeat(192)]],
    ["a tag value", [{ name: "note", value: "v".repeat(192) }]],
])("rejects %s that BookStack would cut", (_label, tags) => {
    expect(() => normalizeTags(tags)).toThrow(
        "tag names and values can have at most 191 characters",
    );
});

test("counts characters, not code units, against the tag limit", () => {
    expect(normalizeTags([{ name: "note", value: "😀".repeat(191) }])).toEqual([
        { name: "note", value: "😀".repeat(191) },
    ]);
});
