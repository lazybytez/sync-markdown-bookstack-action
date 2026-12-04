import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { localImages } from "./image-files.js";

const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XzWQAAAAASUVORK5CYII=",
    "base64",
);
let workspace;
let file;

beforeEach(async () => {
    workspace = await realpath(
        await mkdtemp(join(tmpdir(), "bookstack-image-files-")),
    );
    await mkdir(join(workspace, "docs", "img"), { recursive: true });
    await writeFile(join(workspace, "docs", "img", "setup.png"), PNG);
    file = join(workspace, "docs", "guide.md");
});
afterEach(async () => rm(workspace, { recursive: true, force: true }));

function sha256(value) {
    return createHash("sha256").update(value).digest("hex");
}

test("identifies an image by its repository path and its content", async () => {
    const [reference] = await localImages(
        "![Setup](img/setup.png)",
        file,
        workspace,
    );

    expect(reference.image).toMatchObject({
        source: "docs/img/setup.png",
        key: sha256("docs/img/setup.png"),
        hash: sha256(PNG),
        extension: "png",
    });
    expect(reference.url).toBe("img/setup.png");
});

test("reads an image linked twice only once", async () => {
    const [first, second] = await localImages(
        "![One](img/setup.png) ![Two](./img/setup.png)",
        file,
        workspace,
    );

    expect(second.image).toBe(first.image);
});

test("accepts an extension in upper case", async () => {
    await writeFile(join(workspace, "docs", "img", "LOGO.PNG"), PNG);

    const [reference] = await localImages(
        "![Logo](img/LOGO.PNG)",
        file,
        workspace,
    );
    expect(reference.image.extension).toBe("png");
});

test.each([
    ["an unsupported format", "![Notes](img/missing.txt)"],
    ["an absolute URL", "![Remote](https://example.com/p.png)"],
    ["an inherited object key as extension", "![Odd](img/missing.constructor)"],
])("ignores %s without reading it", async (_label, markdown) => {
    await expect(localImages(markdown, file, workspace)).resolves.toEqual([]);
});

test.each([
    ["a directory", "img/folder.png", "regular file"],
    ["Git metadata in upper case", ".GIT/setup.png", "inside Git metadata"],
])("rejects %s", async (_label, link, message) => {
    await mkdir(join(workspace, "docs", "img", "folder.png"));
    await mkdir(join(workspace, "docs", ".GIT"));
    await writeFile(join(workspace, "docs", ".GIT", "setup.png"), PNG);

    await expect(
        localImages(`![Image](${link})`, file, workspace),
    ).rejects.toThrow(`Could not read image "${link}"`);
    await expect(
        localImages(`![Image](${link})`, file, workspace),
    ).rejects.toThrow(message);
});
