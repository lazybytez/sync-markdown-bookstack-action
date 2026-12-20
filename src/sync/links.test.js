import { expect, test } from "vitest";
import { repositoryLocation } from "./links.js";

const github = {
    GITHUB_SERVER_URL: "https://github.com/",
    GITHUB_REPOSITORY: "org/repo",
    GITHUB_SHA: "abc123",
};

test.each([
    ["the branch of a push", { GITHUB_REF_TYPE: "branch" }, "main"],
    ["the tag of a release", { GITHUB_REF_TYPE: "tag" }, "main"],
    ["the commit of any other run", { GITHUB_REF_TYPE: "" }, "abc123"],
    [
        "the commit without a ref name",
        { GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "" },
        "abc123",
    ],
])("links repository files at %s", (_label, env, ref) => {
    expect(
        repositoryLocation({ ...github, GITHUB_REF_NAME: "main", ...env }),
    ).toEqual({
        serverUrl: "https://github.com",
        repository: "org/repo",
        ref,
    });
});

test("has no location outside GitHub Actions", () => {
    expect(repositoryLocation({})).toBeUndefined();
});
