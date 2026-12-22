import { expect, test, vi } from "vitest";
import { createKrokiClient } from "./client.js";

const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XzWQAAAAASUVORK5CYII=",
    "base64",
);

test("posts the diagram source and returns the PNG", async () => {
    const fetch = vi.fn(async () => new Response(PNG));
    const kroki = createKrokiClient({ url: "http://kroki:8000/", fetch });

    await expect(
        kroki.render("mermaid", "graph TD\n A --> B"),
    ).resolves.toEqual(PNG);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("http://kroki:8000/mermaid/png");
    expect(init).toMatchObject({
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "graph TD\n A --> B",
    });
});

test("reports the first line of a rendering error", async () => {
    const fetch = vi.fn(
        async () =>
            new Response(
                "Error 400: SyntaxError: Parse error on line 4:\n...",
                {
                    status: 400,
                },
            ),
    );
    const kroki = createKrokiClient({ url: "http://kroki:8000", fetch });

    await expect(kroki.render("mermaid", "graph")).rejects.toThrow(
        /^Kroki could not render the diagram \(HTTP 400\): Error 400: SyntaxError: Parse error on line 4:$/,
    );
});

test("reports an unreachable server without the request details", async () => {
    const fetch = vi.fn(async () => {
        throw new TypeError("fetch failed: ECONNREFUSED 10.0.0.1");
    });
    const kroki = createKrokiClient({ url: "http://kroki:8000", fetch });

    await expect(kroki.render("mermaid", "graph")).rejects.toThrow(
        /^Kroki is not reachable at http:\/\/kroki:8000$/,
    );
});

test("rejects an answer that is not a PNG", async () => {
    const fetch = vi.fn(async () => new Response("<svg/>"));
    const kroki = createKrokiClient({ url: "http://kroki:8000", fetch });

    await expect(kroki.render("mermaid", "graph")).rejects.toThrow(
        "Kroki did not return a PNG image",
    );
});

test("does not print an error answer that is not text", async () => {
    const fetch = vi.fn(
        async () =>
            new Response(PNG, {
                status: 400,
                headers: { "Content-Type": "image/png" },
            }),
    );
    const kroki = createKrokiClient({ url: "http://kroki:8000", fetch });

    await expect(kroki.render("mermaid", "graph")).rejects.toThrow(
        /^Kroki could not render the diagram \(HTTP 400\): no error message$/,
    );
});

test("asks for no particular error format, so Kroki explains errors in text", async () => {
    const fetch = vi.fn(async () => new Response(PNG));
    const kroki = createKrokiClient({ url: "http://kroki:8000", fetch });

    await kroki.render("mermaid", "graph");
    expect(fetch.mock.calls[0][1].headers).not.toHaveProperty("Accept");
});

test("names only the origin of a server whose path holds a secret", async () => {
    const fetch = vi.fn(async () => {
        throw new TypeError("fetch failed");
    });
    const kroki = createKrokiClient({
        url: "https://kroki.example/secret-token",
        fetch,
    });

    await expect(kroki.render("mermaid", "graph")).rejects.toThrow(
        /^Kroki is not reachable at https:\/\/kroki\.example$/,
    );
});

test("reads the error of the Mermaid container on its own", async () => {
    const error = {
        message: "Parse error on line 2:\n...",
        name: "SyntaxError",
    };
    const fetch = vi.fn(async () => Response.json({ error }, { status: 400 }));
    const kroki = createKrokiClient({ url: "http://kroki:8000", fetch });

    await expect(kroki.render("mermaid", "graph")).rejects.toThrow(
        /^Kroki could not render the diagram \(HTTP 400\): Parse error on line 2:$/,
    );
});
