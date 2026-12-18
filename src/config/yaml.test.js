import { expect, test } from "vitest";
import { isMapping, parseYamlMapping, rejectUnknownKeys } from "./yaml.js";

const options = { keys: ["name", "priority"], name: "metadata" };

test.each([
    ["an empty document", ""],
    ["a document with only comments", "# nothing set yet"],
])("reads %s as an empty mapping", (_label, yaml) => {
    expect(parseYamlMapping(yaml, options)).toEqual({});
});

test("returns a mapping with allowed keys", () => {
    expect(parseYamlMapping("name: Ops\npriority: 2", options)).toEqual({
        name: "Ops",
        priority: 2,
    });
});

test.each([
    ["an unknown key", "title: Ops", 'unknown key "title"'],
    ["an explicit null", "null", "metadata must be a mapping"],
    ["a scalar", "Operations", "metadata must be a mapping"],
    ["a list", "- name", "metadata must be a mapping"],
    ["a second document", "name: a\n---\nname: b", "invalid YAML"],
    ["a duplicate key", "name: a\nname: b", "invalid YAML"],
    ["unclosed YAML", "name: [", "invalid YAML"],
])("rejects %s", (_label, yaml, message) => {
    expect(() => parseYamlMapping(yaml, options)).toThrow(message);
});

test.each([
    [{}, true],
    [{ a: 1 }, true],
    [null, false],
    [[], false],
    ["text", false],
])("treats %j as a mapping: %s", (value, mapping) => {
    expect(isMapping(value)).toBe(mapping);
});

test("names the first unknown key", () => {
    expect(() => rejectUnknownKeys({ a: 1, b: 2, c: 3 }, ["a"])).toThrow(
        'unknown key "b"',
    );
    expect(() => rejectUnknownKeys({ a: 1 }, ["a", "b"])).not.toThrow();
});
