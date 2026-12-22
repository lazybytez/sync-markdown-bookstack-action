import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browser, install } from "@puppeteer/browsers";
import puppeteer, { ProtocolError, PUPPETEER_REVISIONS } from "puppeteer-core";

const CHROME = Browser.CHROMEHEADLESSSHELL;
const CACHE_DIRECTORY = "sync-markdown-bookstack-action";
const MISSING_LIBRARY = /error while loading shared libraries: ([^:\s]+)/;
// Chrome names its sandbox or the namespaces behind it when they are blocked.
const SANDBOX_BLOCKED = /sandbox|namespace/i;
const TIMEOUT = 60_000;
const CHROME_ARGS = Object.freeze(["--disable-dev-shm-usage"]);
const NO_SANDBOX = "--no-sandbox";
const VIEWPORT = Object.freeze({ width: 1200, height: 800 });
const PAGE = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<style>body { margin: 0; background: white; } svg { display: block; }</style>`;

function firstLine(error) {
    return error.message.split("\n", 1)[0].trim();
}

/**
 * Returns the path of Chrome, which is `CHROME_PATH` or a download of the
 * release that Puppeteer supports.
 *
 * The download goes to the tool cache of the runner, where self-hosted runners
 * keep it for the next run.
 */
async function provideChrome(env, download) {
    if (env.CHROME_PATH) {
        return env.CHROME_PATH;
    }
    const cache = env.RUNNER_TOOL_CACHE || env.RUNNER_TEMP || tmpdir();
    try {
        const { executablePath } = await download({
            browser: CHROME,
            buildId: PUPPETEER_REVISIONS[CHROME],
            cacheDir: join(cache, CACHE_DIRECTORY),
        });
        return executablePath;
    } catch (error) {
        throw new Error(`Chrome could not be downloaded: ${error.message}`);
    }
}

function startError(error) {
    const library = MISSING_LIBRARY.exec(error.message)?.[1];
    return new Error(
        library
            ? `Chrome needs the system library ${library}, which the runner does not have`
            : `Chrome could not start: ${firstLine(error)}`,
        { cause: error },
    );
}

/**
 * Starts Chrome with an environment that holds none of the action's inputs,
 * since those include the API token.
 *
 * Some runners do not allow the sandbox of Chrome, such as containers. Chrome
 * is started without it there, and the log says so.
 */
async function startChrome({ env, log, download, launch }) {
    const options = {
        executablePath: await provideChrome(env, download),
        protocolTimeout: TIMEOUT,
        defaultViewport: VIEWPORT,
        env: { PATH: env.PATH, HOME: tmpdir() },
    };
    const start = (args) =>
        launch({ ...options, args }).catch((error) => {
            throw startError(error);
        });

    try {
        return await start([...CHROME_ARGS]);
    } catch (error) {
        if (!SANDBOX_BLOCKED.test(error.cause.message)) {
            throw error;
        }
    }
    log(
        "Chrome runs without its sandbox, because the runner does not allow it",
    );
    return start([...CHROME_ARGS, NO_SANDBOX]);
}

function drawError(error) {
    if (error instanceof ProtocolError && error.message.includes("timed out")) {
        return new Error(
            `Mermaid did not finish the diagram within ${TIMEOUT / 1000} seconds`,
        );
    }
    return new Error(
        `Mermaid could not render the diagram: ${firstLine(error)}`,
    );
}

/**
 * Creates a renderer that draws Mermaid diagrams with Chrome.
 *
 * Chrome is downloaded and started for the first diagram. Every diagram gets
 * its own page without network access.
 * @param {object} options
 * @param {string} options.script The script built from `page.js`.
 * @param {(message: string) => void} options.log
 * @param {Record<string, string|undefined>} [options.env]
 * @param {typeof install} [options.download]
 * @param {typeof puppeteer.launch} [options.launch]
 */
export function createMermaidRenderer({
    script,
    log,
    env = process.env,
    download = install,
    launch = (options) => puppeteer.launch(options),
}) {
    let browser;

    async function draw(page, source) {
        await page.setOfflineMode(true);
        await page.setContent(PAGE);
        await page.evaluate(script);
        try {
            await page.evaluate((text) => globalThis.drawDiagram(text), source);
        } catch (error) {
            throw drawError(error);
        }
        const diagram = await page.$("svg");
        return Buffer.from(await diagram.screenshot({ type: "png" }));
    }

    return {
        /**
         * Renders one Mermaid diagram to PNG.
         * @param {string} source
         * @returns {Promise<Buffer>}
         */
        async render(source) {
            browser ??= startChrome({ env, log, download, launch });
            const page = await (await browser).newPage();
            try {
                return await draw(page, source);
            } finally {
                await page.close();
            }
        },

        /** Stops Chrome when it was started. */
        async close() {
            const started = await browser?.catch(() => undefined);
            await started?.close();
        },
    };
}
