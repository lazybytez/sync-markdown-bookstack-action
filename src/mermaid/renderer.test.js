import { tmpdir } from "node:os";
import { ProtocolError } from "puppeteer-core";
import { expect, test, vi } from "vitest";
import { createMermaidRenderer } from "./renderer.js";

const environment = {
    CHROME_PATH: "/opt/chrome",
    PATH: "/usr/bin",
    "INPUT_TOKEN-SECRET": "secret",
};

function setup({ drawError, env = environment } = {}) {
    const page = {
        setOfflineMode: vi.fn(async () => {}),
        setContent: vi.fn(async () => {}),
        evaluate: vi.fn(async (code) => {
            if (typeof code === "function" && drawError) {
                throw drawError;
            }
        }),
        $: vi.fn(async () => ({
            screenshot: async () => new Uint8Array([1, 2]),
        })),
        close: vi.fn(async () => {}),
    };
    const browser = {
        newPage: vi.fn(async () => page),
        close: vi.fn(async () => {}),
    };
    const launch = vi.fn(async () => browser);
    const download = vi.fn(async () => ({ executablePath: "/cache/chrome" }));
    const log = vi.fn();
    const renderer = createMermaidRenderer({
        script: "script",
        log,
        env,
        download,
        launch,
    });
    return { renderer, log, download, launch, browser, page };
}

test("starts Chrome once and draws every diagram on its own offline page", async () => {
    const { renderer, launch, browser, page } = setup();

    await expect(renderer.render("graph TD")).resolves.toEqual(
        Buffer.from([1, 2]),
    );
    await renderer.render("graph LR");
    await renderer.close();

    expect(launch).toHaveBeenCalledTimes(1);
    expect(browser.newPage).toHaveBeenCalledTimes(2);
    expect(page.setOfflineMode).toHaveBeenCalledWith(true);
    expect(page.evaluate).toHaveBeenCalledWith("script");
    expect(page.evaluate).toHaveBeenLastCalledWith(
        expect.any(Function),
        "graph LR",
    );
    expect(page.close).toHaveBeenCalledTimes(2);
    expect(browser.close).toHaveBeenCalledTimes(1);
});

test("does not pass the inputs of the action to Chrome", async () => {
    const { renderer, launch } = setup();

    await renderer.render("graph TD");
    expect(launch.mock.calls[0][0]).toMatchObject({
        executablePath: "/opt/chrome",
        env: { PATH: "/usr/bin", HOME: tmpdir() },
    });
    expect(JSON.stringify(launch.mock.calls)).not.toContain("secret");
});

test.each([
    "No usable sandbox!",
    "Running as root without --no-sandbox is not supported.",
    "Failed to move to new namespace: Operation not permitted",
])("starts Chrome without its sandbox and logs it after %j", async (reason) => {
    const { renderer, launch, log } = setup();
    launch.mockRejectedValueOnce(
        new Error(`Failed to launch the browser process\n\nstderr:\n${reason}`),
    );

    await renderer.render("graph TD");
    const args = launch.mock.calls.map(([options]) => options.args);
    expect(args[0]).not.toContain("--no-sandbox");
    expect(args[1]).toContain("--no-sandbox");
    expect(log).toHaveBeenCalledExactlyOnceWith(
        "Chrome runs without its sandbox, because the runner does not allow it",
    );
});

test("keeps the sandbox when Chrome fails for another reason", async () => {
    const { renderer, launch, log } = setup();
    launch.mockRejectedValue(new Error("Browser was not found"));

    await expect(renderer.render("graph TD")).rejects.toThrow(
        "Chrome could not start: Browser was not found",
    );
    expect(launch).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
});

test("reports a Chrome that cannot start", async () => {
    const { renderer, launch } = setup();
    launch.mockRejectedValue(new Error("Failed to launch\n\nstderr: ..."));

    await expect(renderer.render("graph TD")).rejects.toThrow(
        /^Chrome could not start: Failed to launch$/,
    );
    await expect(renderer.close()).resolves.toBeUndefined();
});

test("names a system library that the runner does not have", async () => {
    const { renderer, launch } = setup();
    launch.mockRejectedValue(
        new Error(
            "Failed to launch\n\nchrome: error while loading shared libraries: libnspr4.so: cannot open",
        ),
    );

    await expect(renderer.render("graph TD")).rejects.toThrow(
        "Chrome needs the system library libnspr4.so, which the runner does not have",
    );
});

test("downloads the Chrome release of Puppeteer to the tool cache", async () => {
    const { renderer, download, launch } = setup({
        env: { RUNNER_TOOL_CACHE: "/tools" },
    });

    await renderer.render("graph TD");
    expect(download).toHaveBeenCalledWith({
        browser: "chrome-headless-shell",
        buildId: expect.stringMatching(/^\d+(\.\d+){3}$/),
        cacheDir: "/tools/sync-markdown-bookstack-action",
    });
    expect(launch.mock.calls[0][0].executablePath).toBe("/cache/chrome");
});

test("uses CHROME_PATH instead of a download", async () => {
    const { renderer, download } = setup();

    await renderer.render("graph TD");
    expect(download).not.toHaveBeenCalled();
});

test("reports a failed download", async () => {
    const { renderer, download } = setup({ env: {} });
    download.mockRejectedValue(new Error("connect ETIMEDOUT"));

    await expect(renderer.render("graph TD")).rejects.toThrow(
        "Chrome could not be downloaded: connect ETIMEDOUT",
    );
});

test("reports the first line of a diagram error and closes the page", async () => {
    const { renderer, page } = setup({
        drawError: new Error("Parse error on line 2:\n...A -->"),
    });

    await expect(renderer.render("graph TD")).rejects.toThrow(
        /^Mermaid could not render the diagram: Parse error on line 2:$/,
    );
    expect(page.close).toHaveBeenCalledTimes(1);
});

test("reports a diagram that does not finish", async () => {
    const { renderer } = setup({
        drawError: new ProtocolError(
            "Runtime.callFunctionOn timed out. Increase the 'protocolTimeout' setting",
        ),
    });

    await expect(renderer.render("graph TD")).rejects.toThrow(
        /^Mermaid did not finish the diagram within 60 seconds$/,
    );
});

test("does nothing on close when no diagram was rendered", async () => {
    const { renderer, launch } = setup();

    await renderer.close();
    expect(launch).not.toHaveBeenCalled();
});
