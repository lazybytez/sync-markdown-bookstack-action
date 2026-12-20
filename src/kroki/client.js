import { fileTypeFromBuffer } from "file-type";

const DEFAULT_TIMEOUT = 60_000;
const PNG = "image/png";

/**
 * Returns the first line of an error body, which holds Kroki's message.
 */
function firstLine(text) {
    return text.split("\n", 1)[0].trim() || "no error message";
}

/**
 * Creates a client that renders diagrams with a Kroki server.
 *
 * Diagrams are sent as plain text and come back as PNG, because the
 * BookStack gallery does not accept SVG. The diagram source is sent to the
 * server, so it should run next to the job.
 * @param {object} options
 * @param {string} options.url Base URL of the Kroki server.
 * @param {typeof globalThis.fetch} [options.fetch]
 * @param {number} [options.timeout] Milliseconds allowed for each diagram.
 */
export function createKrokiClient({
    url,
    fetch = globalThis.fetch,
    timeout = DEFAULT_TIMEOUT,
}) {
    const baseUrl = url.replace(/\/+$/, "");
    // Errors name only the origin, because a path can hold a secret.
    const { origin } = new URL(baseUrl);

    /**
     * Renders one diagram to PNG.
     * @param {string} type Diagram type of Kroki, such as `mermaid`.
     * @param {string} source
     * @returns {Promise<Buffer>}
     */
    async function render(type, source) {
        let response;
        try {
            response = await fetch(`${baseUrl}/${type}/png`, {
                method: "POST",
                headers: { "Content-Type": "text/plain" },
                body: source,
                signal: AbortSignal.timeout(timeout),
            });
        } catch {
            throw new Error(`Kroki is not reachable at ${origin}`);
        }

        if (!response.ok) {
            const isText = response.headers
                .get("Content-Type")
                ?.startsWith("text/");
            const text = isText ? await response.text().catch(() => "") : "";
            const detail = firstLine(text);
            throw new Error(
                `Kroki could not render the diagram (HTTP ${response.status}): ${detail}`,
            );
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        if ((await fileTypeFromBuffer(bytes))?.mime !== PNG) {
            throw new Error("Kroki did not return a PNG image");
        }
        return bytes;
    }

    return { render };
}
