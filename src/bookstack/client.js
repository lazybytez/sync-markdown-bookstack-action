const MAX_ATTEMPTS = 3;
const MAX_RETRY_DELAY = 60_000;
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_PAGE_SIZE = 100;
const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "PUT", "DELETE"]);

/**
 * @typedef {object} Transport How requests are sent and retried.
 * @property {typeof globalThis.fetch} fetch
 * @property {(milliseconds: number) => Promise<void>} sleep
 * @property {number} timeout Milliseconds allowed for each attempt.
 */

function wait(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function requestError(method, path, detail, status) {
    const http = status === undefined ? "" : ` (HTTP ${status})`;
    return new Error(`${method} ${path} failed${http}: ${detail}`);
}

/**
 * Returns the URL of the API below a BookStack installation.
 * @param {string} baseUrl
 */
function apiUrlOf(baseUrl) {
    const url = URL.parse(baseUrl);
    if (!url || !["http:", "https:"].includes(url.protocol)) {
        throw new Error("Invalid BookStack base URL");
    }

    url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/`;
    url.search = "";
    url.hash = "";
    return url;
}

/**
 * Resolves an API path with its query against the API URL.
 *
 * Returns `undefined` for anything that would leave the API, such as another
 * host or a path outside `/api/`, so the token is never sent elsewhere.
 * @param {URL} apiUrl
 * @param {string} path
 * @param {Record<string, string|number>} query
 */
function resolveEndpoint(apiUrl, path, query) {
    const url = URL.parse(path.replace(/^\/+/, ""), apiUrl);
    const insideApi =
        url &&
        url.origin === apiUrl.origin &&
        url.pathname.startsWith(apiUrl.pathname) &&
        !url.username &&
        !url.password;
    if (!insideApi) {
        return undefined;
    }

    for (const [key, value] of Object.entries(query)) {
        url.searchParams.set(key, value);
    }
    return url;
}

/**
 * Returns the path of a resolved endpoint relative to the API, for messages.
 */
function apiPath(apiUrl, url) {
    return `${url.pathname.slice(apiUrl.pathname.length - 1)}${url.search}`;
}

function requestInit(method, headers, body, failure) {
    const init = { method, headers: { ...headers }, redirect: "manual" };
    if (body === undefined) {
        return init;
    }

    init.headers["Content-Type"] = "application/json";
    try {
        init.body = JSON.stringify(body);
    } catch {
        throw failure("could not serialize request body");
    }
    return init;
}

/**
 * Returns how long to wait before the next attempt.
 *
 * The delay grows with each attempt. A `Retry-After` header can extend it up
 * to one minute.
 * @param {number} attempt
 * @param {string|null} [retryAfter]
 */
function retryDelay(attempt, retryAfter) {
    const backoff = attempt * 1000;
    if (!retryAfter) {
        return backoff;
    }

    const requested = /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : Date.parse(retryAfter) - Date.now();
    if (Number.isNaN(requested)) {
        return backoff;
    }
    return Math.max(backoff, Math.min(requested, MAX_RETRY_DELAY));
}

/**
 * Sends one attempt and reads its body.
 *
 * Network errors are returned as `{failed: true}` instead of thrown, because
 * their details may contain the request with its token.
 * @param {Transport} transport
 * @returns {Promise<{response: Response, text: string}|{failed: true, status?: number}>}
 */
async function sendOnce(transport, url, init) {
    let response;
    try {
        response = await transport.fetch(url, {
            ...init,
            signal: AbortSignal.timeout(transport.timeout),
        });
        return { response, text: await response.text() };
    } catch {
        return { failed: true, status: response?.status };
    }
}

/**
 * Sends a request and retries network errors and HTTP 429.
 *
 * A write that fails with a network error is not retried, because it may
 * already have been applied.
 * @param {Transport} transport
 * @param {URL} url
 * @param {RequestInit} init
 * @param {(detail: string, status?: number) => Error} failure
 */
async function sendWithRetries(transport, url, init, failure) {
    const retryable = IDEMPOTENT_METHODS.has(init.method.toUpperCase());
    let lastStatus;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const result = await sendOnce(transport, url, init);
        const lastAttempt = attempt === MAX_ATTEMPTS;

        if (result.failed && !retryable) {
            throw failure(
                "network error, write outcome unknown",
                result.status,
            );
        }
        if (!result.failed && (result.response.status !== 429 || lastAttempt)) {
            return result;
        }

        lastStatus = result.status;
        if (!lastAttempt) {
            const retryAfter = result.failed
                ? undefined
                : result.response.headers.get("Retry-After");
            await transport.sleep(retryDelay(attempt, retryAfter));
        }
    }
    throw failure(`network error after ${MAX_ATTEMPTS} attempts`, lastStatus);
}

function parseBody(text, invalid) {
    if (!text) {
        return undefined;
    }
    try {
        return JSON.parse(text);
    } catch {
        throw invalid();
    }
}

/**
 * Returns the parsed body of a successful response, or throws the error that
 * BookStack reported.
 */
function readResponse(response, text, failure) {
    const fallback = response.statusText || "no BookStack error message";
    const result = parseBody(text, () =>
        failure(
            response.ok ? "invalid JSON response" : fallback,
            response.status,
        ),
    );
    if (response.ok) {
        return result;
    }

    const message = result?.error?.message;
    throw failure(
        typeof message === "string" && message ? message : fallback,
        response.status,
    );
}

function isListPage(page) {
    return (
        Array.isArray(page?.data) &&
        Number.isSafeInteger(page.total) &&
        page.total >= 0
    );
}

/**
 * Creates a client for the JSON API of a BookStack installation.
 *
 * Requests are limited to the API below `baseUrl`. Reads and HTTP 429 are
 * retried, and errors name the method and path but never the token.
 * @param {object} options
 * @param {string} options.baseUrl
 * @param {string} options.tokenId
 * @param {string} options.tokenSecret
 * @param {typeof globalThis.fetch} [options.fetch]
 * @param {(milliseconds: number) => Promise<void>} [options.sleep]
 * @param {number} [options.timeout] Milliseconds allowed for each attempt.
 */
export function createBookStackClient({
    baseUrl,
    tokenId,
    tokenSecret,
    fetch = globalThis.fetch,
    sleep = wait,
    timeout = DEFAULT_TIMEOUT,
}) {
    const apiUrl = apiUrlOf(baseUrl);
    const transport = { fetch, sleep, timeout };
    const headers = {
        Accept: "application/json",
        Authorization: `Token ${tokenId}:${tokenSecret}`,
    };

    /**
     * Sends a request to an API path and returns the parsed JSON response.
     * @param {string} method
     * @param {string} path Path below `/api`, such as `/pages/1`.
     * @param {{body?: unknown, query?: Record<string, string|number>}} [options]
     */
    async function request(method, path, { body, query = {} } = {}) {
        const url = resolveEndpoint(apiUrl, path, query);
        if (!url) {
            throw requestError(
                method,
                path,
                "endpoint is outside the BookStack API",
            );
        }

        const failure = (detail, status) =>
            requestError(method, apiPath(apiUrl, url), detail, status);
        const init = requestInit(method, headers, body, failure);
        const { response, text } = await sendWithRetries(
            transport,
            url,
            init,
            failure,
        );
        return readResponse(response, text, failure);
    }

    /**
     * Fetches all items of a listing endpoint, page by page.
     * @param {string} path
     * @param {{count?: number}} [options] Items per page.
     * @returns {Promise<object[]>}
     */
    async function list(path, { count = DEFAULT_PAGE_SIZE } = {}) {
        if (!Number.isSafeInteger(count) || count < 1) {
            throw requestError(
                "GET",
                path,
                "page count must be a positive integer",
            );
        }

        const items = [];
        let page;
        do {
            page = await request("GET", path, {
                query: { count, offset: items.length },
            });
            if (!isListPage(page)) {
                throw requestError(
                    "GET",
                    path,
                    "invalid BookStack list response",
                );
            }
            items.push(...page.data);
        } while (page.data.length > 0 && items.length < page.total);
        return items;
    }

    return { request, list };
}
