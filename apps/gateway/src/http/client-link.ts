import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import { GatewayError } from "../contracts/error.ts";
import { portOf } from "../contracts/network.ts";
import { errorBody } from "../domain/api-errors.ts";
import { messagesError } from "./messages.ts";

// Optional client-side loopback hop. Retry only reads of an existing stream,
// never inference POSTs. The client sees the original SSE stream byte-for-byte.

const generation = new Set([
    "/v1/messages",
    "/v1/responses",
    "/v1/chat/completions",
    "/v1/responses/compact",
    "/v1/images/generations",
]);
const hop = new Set([
    "connection",
    "proxy-connection",
    "transfer-encoding",
    "keep-alive",
    "upgrade",
    "te",
    "trailer",
    "proxy-authorization",
    "proxy-authenticate",
    "host",
    "x-local-recovery",
    "x-local-stream-id",
    "x-local-stream-offset",
]);
function endToEnd(headers: http.IncomingHttpHeaders) {
    const skip = new Set([
        ...hop,
        ...(headers.connection || "")
            .toLowerCase()
            .split(",")
            .map((x) => x.trim()),
    ]);
    return Object.fromEntries(Object.entries(headers).filter(([k]) => !skip.has(k)));
}
function send(
    url: URL,
    method: string | undefined,
    headers: http.OutgoingHttpHeaders,
    signal: AbortSignal,
    body?: Buffer,
) {
    return new Promise<http.IncomingMessage>((resolve, reject) => {
        const call = (url.protocol === "https:" ? https : http).request(
            url,
            { headers, method: method ?? "GET", signal },
            resolve,
        );
        // Socket inactivity timeouts start only after a connection has been established.
        const connect = setTimeout(
            () => call.destroy(new GatewayError("link_connect_timeout", "link connection timeout")),
            15000,
        );
        connect.unref();
        const connected = () => clearTimeout(connect);
        call.once("socket", (socket) => {
            if (socket.connecting) {
                socket.once(url.protocol === "https:" ? "secureConnect" : "connect", connected);
            } else {
                connected();
            }
        });
        call.once("close", connected);
        call.on("error", reject);
        call.setTimeout(300000, () => call.destroy(new GatewayError("link_timeout", "link timeout")));
        call.end(body);
    });
}

export async function startLink({
    base = "http://127.0.0.1:18741/v1",
    port = 0,
    wait = sleep,
    onEvent = () => {},
}: {
    readonly base?: string | undefined;
    readonly port?: number;
    readonly wait?: (
        ms: number | undefined,
        value: null,
        options: { readonly signal: AbortSignal },
    ) => Promise<unknown>;
    readonly onEvent?: (event: { readonly type: string; readonly [key: string]: unknown }) => void;
} = {}) {
    const origin = new URL(base);
    if (
        origin.username ||
        origin.password ||
        origin.search ||
        origin.hash ||
        !/^\/v1\/?$/.test(origin.pathname) ||
        !(origin.protocol === "https:" || (origin.protocol === "http:" && origin.hostname === "127.0.0.1"))
    ) {
        throw new GatewayError("invalid_link_url", "Use a fixed HTTPS or loopback /v1 base URL");
    }
    const denied = new Map<string, number>(),
        salt = randomBytes(32);
    const server = http.createServer(async (req, res) => {
        const requestId = randomBytes(12).toString("hex");
        const path = (req.url?.split("?")[0] ?? "").replace(/\/$/, "");
        const reject = (status: number, code: string) => {
            const result = errorBody(status, code, requestId);
            res.writeHead(status, {
                "content-type": "application/json",
                "cache-control": "no-store",
                "x-request-id": requestId,
                ...(status === 402 ? { "x-local-quota-blocked": "1", "x-should-retry": "false" } : {}),
            });
            res.end(JSON.stringify(path === "/v1/messages" ? messagesError(status, result, requestId) : result));
        };
        const abort = new AbortController();
        let id: string | undefined,
            finished = false,
            offset = 0,
            attempts = 0;
        const auth =
            req.headers.authorization ??
            (path === "/v1/messages" && req.headers["x-api-key"] ? "Bearer " + req.headers["x-api-key"] : null);
        const cursorHeaders = () => ({
            authorization: auth ?? "",
            "x-local-stream-offset": String(offset),
            "accept-encoding": "identity",
        });
        const resource = () => new URL("/v1/streams/" + id, origin);
        res.on("close", () => {
            if (res.writableFinished) {
                return;
            }
            abort.abort();
            if (id && !finished) {
                send(resource(), "DELETE", cursorHeaders(), AbortSignal.timeout(1800))
                    .then((r) => r.resume())
                    .catch(() => {});
            }
        });
        try {
            if (req.headers.origin || req.headers.host !== "127.0.0.1:" + portOf(server) || !auth) {
                return reject(401, "invalid_api_key");
            }
            const gen = req.method === "POST" && generation.has(path);
            const upload = req.method === "POST" && ["/v1/files", "/v1/audio/transcriptions"].includes(path);
            const remove = req.method === "DELETE" && /^\/v1\/files\/file-[a-f0-9]{40}$/.test(path);
            if (
                !gen &&
                !upload &&
                !remove &&
                !(req.method === "GET" && /^\/v1\/(models(\/[A-Za-z0-9._-]+)?|capabilities|usage)$/.test(path))
            ) {
                return reject(404, "unknown_endpoint");
            }
            const target = new URL(req.url ?? "", origin);
            if (target.origin !== origin.origin || target.pathname.replace(/\/$/, "") !== path) {
                return reject(400, "invalid_path");
            }
            const identity = createHmac("sha256", salt)
                .update(auth.replace(/^Bearer +/i, "Bearer "))
                .digest("hex");
            const requiresQuota = gen || upload;
            if (requiresQuota && (denied.get(identity) ?? 0) > Date.now()) {
                req.resume();
                onEvent({ type: "quota_blocked" });
                return reject(402, "insufficient_quota");
            }
            const parts = [];
            let size = 0;
            for await (const chunk of req) {
                size += chunk.length;
                if (size > (upload ? 26 : 8) * 1024 * 1024) {
                    return reject(413, "request_too_large");
                }
                parts.push(chunk);
            }
            const headers: http.OutgoingHttpHeaders = { ...endToEnd(req.headers), "accept-encoding": "identity" };
            if (gen) {
                headers["x-local-recovery"] = "v1";
            }
            let up = await send(target, req.method, headers, abort.signal, Buffer.concat(parts));
            if (requiresQuota && up.statusCode === 402 && up.headers["x-local-quota-remaining"] === "0") {
                const ms = Number(up.headers["x-local-quota-backoff-ms"]);
                if (ms > 0 && ms <= 30000) {
                    if (denied.size >= 512) {
                        const oldest = denied.keys().next();
                        if (!oldest.done) {
                            denied.delete(oldest.value);
                        }
                    }
                    denied.set(identity, Date.now() + Math.max(0, ms - 1000));
                }
            }
            const candidate = up.headers["x-local-stream-id"];
            if (gen && up.statusCode === 200 && typeof candidate === "string" && /^[a-f0-9]{40}$/.test(candidate)) {
                id = candidate;
            }
            res.writeHead(up.statusCode ?? 502, endToEnd(up.headers));
            for (;;) {
                try {
                    for await (const buf of up) {
                        abort.signal.throwIfAborted();
                        if (!res.write(buf)) {
                            await once(res, "drain", { signal: abort.signal });
                        }
                        offset += buf.length;
                    }
                    if (!up.complete) {
                        throw new GatewayError("truncated_message", "truncated message");
                    }
                    finished = true;
                    res.end();
                    onEvent({ type: "end", status: up.statusCode, attempts, bytes: offset });
                    return;
                } catch (err) {
                    if (!id || abort.signal.aborted) {
                        throw err;
                    }
                    let attached = false;
                    while (attempts < 3) {
                        await wait([150, 450, 1200][attempts++], null, { signal: abort.signal });
                        let next: http.IncomingMessage;
                        try {
                            next = await send(resource(), "GET", cursorHeaders(), abort.signal);
                        } catch {
                            continue;
                        }
                        if (next.statusCode === 409) {
                            next.resume();
                            continue;
                        }
                        if (
                            next.statusCode !== 200 ||
                            next.headers["x-local-stream-id"] !== id ||
                            next.headers["x-local-stream-offset"] !== String(offset)
                        ) {
                            next.destroy();
                            throw new GatewayError("cursor_unavailable", "unavailable cursor");
                        }
                        onEvent({ type: "resumed", attempts, offset });
                        up = next;
                        attached = true;
                        break;
                    }
                    if (!attached) {
                        throw err;
                    }
                }
            }
        } catch {
            if (!res.destroyed) {
                if (res.headersSent) {
                    res.destroy();
                } else {
                    reject(502, "upstream_stream_closed");
                }
            }
        }
    });
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    return {
        url: "http://127.0.0.1:" + portOf(server) + "/v1",
        close() {
            server.close();
            server.closeAllConnections();
        },
    };
}
