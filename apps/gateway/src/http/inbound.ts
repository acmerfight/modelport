import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { WebSocket } from "ws";
import { localRequire as require } from "../config/dependencies.ts";
import { GatewayError } from "../contracts/error.ts";
import { events } from "../contracts/events.ts";
import { portOf } from "../contracts/network.ts";
import type { Draft } from "../contracts/wire.ts";
import { isRecord } from "../contracts/wire.ts";
import type { readPolicy } from "../domain/key-policy.ts";

// Optional localhost Responses WebSocket adapter. Each socket owns one bounded history.
// Reuse the same HTTP route for validation, accounting, timeouts and authorization.

const limit = 8 * 1024 * 1024;
export function attachSocket(
    server: Server,
    authorize: (key?: string) => {
        readonly identity: string | number;
        readonly connections: number;
        readonly policy: ReturnType<typeof readPolicy> | undefined;
    } | null,
    checkMember: (
        key: string | undefined,
        identity: string | number,
        signal: AbortSignal,
    ) => Promise<401 | 503 | undefined>,
    rejected?: (
        id: string,
        stage: "upgrade" | "frame",
        status: number,
        error: string,
        identity?: string | number,
    ) => void,
) {
    const { WebSocketServer }: typeof import("ws") = require("ws");
    const principals = new WeakMap<WebSocket, { readonly identity: string | number; readonly valid: () => boolean }>();
    const pool = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: limit });
    function liveSockets() {
        const active = [];
        for (const client of pool.clients) {
            const principal = principals.get(client);
            if (!principal?.valid()) {
                client.terminate();
            } else {
                active.push(principal.identity);
            }
        }
        return active;
    }
    const checkSessions = setInterval(liveSockets, 30000);
    checkSessions.unref();
    server.on("upgrade", async (request, socket, head) => {
        socket.on("error", () => socket.destroy());
        const host = "127.0.0.1:" + portOf(server);
        const principal = authorize(request.headers.authorization);
        const deny = (status: number, reason: string, code: string) => {
            const id = randomBytes(12).toString("hex");
            rejected?.(id, "upgrade", status, code, principal?.identity);
            const retry = status === 429 ? "Retry-After: 2\r\n" : "";
            socket.end(`HTTP/1.1 ${status} ${reason}\r\nX-Request-Id: ${id}\r\n${retry}Connection: close\r\n\r\n`);
        };
        if (request.headers.host !== host || request.headers.origin || !principal || request.url !== "/v1/responses") {
            return deny(401, "Unauthorized", "websocket_unauthorized");
        }
        const { identity, connections } = principal;
        const abort = new AbortController();
        socket.once("close", () => abort.abort());
        const check = (signal: AbortSignal) => checkMember(request.headers.authorization, identity, signal);
        const denied = await check(abort.signal);
        if (socket.destroyed) {
            return;
        }
        if (denied === 503) {
            return deny(503, "Service Unavailable", "access_unavailable");
        }
        if (denied || authorize(request.headers.authorization)?.identity !== identity) {
            return deny(401, "Unauthorized", "websocket_unauthorized");
        }
        const live = liveSockets();
        if (live.filter((current) => current === identity).length >= connections) {
            return deny(429, "Too Many Requests", "websocket_key_limit");
        }
        if (live.length >= 8) {
            return deny(503, "Service Unavailable", "websocket_capacity");
        }
        pool.handleUpgrade(request, socket, head, (ws) => {
            const valid = () => authorize(request.headers.authorization)?.identity === identity;
            principals.set(ws, { identity, valid });
            let last:
                    | {
                          readonly id: string | undefined;
                          readonly model: string;
                          readonly key: string;
                          readonly items: readonly unknown[];
                          readonly base?: string | undefined;
                      }
                    | undefined,
                controller: AbortController | undefined;
            const session = randomUUID();
            const send = (o: unknown) => {
                if (ws.readyState === 1) {
                    ws.send(JSON.stringify(o));
                }
            };
            const fail = (code: string, status = 400, forwardedId?: string | null) => {
                const id = forwardedId ?? randomBytes(12).toString("hex");
                if (!forwardedId) {
                    rejected?.(id, "frame", status, code, identity);
                }
                send({ type: "error", status, code, headers: { "x-request-id": id }, error: { code, message: code } });
            };
            const close = () => {
                controller?.abort();
                last = undefined;
            };
            ws.on("close", close);
            ws.on("error", close);
            ws.on("message", async (raw) => {
                if (!valid()) {
                    fail("invalid_api_key", 401);
                    ws.close(1008, "credential expired");
                    return;
                }
                let b: Draft<{
                    readonly type?: string;
                    readonly model: string;
                    readonly input: readonly unknown[];
                    readonly previous_response_id?: string | undefined;
                    readonly prompt_cache_key?: string;
                    readonly generate?: boolean;
                    readonly stream?: boolean;
                }>;
                try {
                    b = JSON.parse(raw.toString());
                } catch {
                    return fail("invalid_json");
                }
                if (b?.type === "response.cancel") {
                    controller?.abort();
                    return;
                }
                if (controller) {
                    return fail("response_in_progress", 409);
                }
                if (principal.policy) {
                    if (b?.type === "response.create" && b.model === undefined && principal.policy.defaultModel) {
                        b.model = principal.policy.defaultModel;
                    }
                    if (
                        typeof b?.model === "string" &&
                        principal.policy.models &&
                        !principal.policy.models.includes(b.model)
                    ) {
                        return fail("model_not_allowed", 403);
                    }
                }
                if (b?.type !== "response.create" || !Array.isArray(b.input) || typeof b.model !== "string") {
                    return fail("invalid_request");
                }
                if (b.previous_response_id != null) {
                    if (last?.id && last.id === b.previous_response_id && last.model === b.model) {
                        b.input = [...last.items, ...b.input];
                        b.prompt_cache_key = last.key;
                        // After reconnect, replay the stored base plus any socket-local turns.
                        b.previous_response_id = last.base;
                    } else if (b.generate === false) {
                        return fail("previous_response_not_found");
                    }
                    // Unknown IDs are resolved only by the authenticated, opt-in HTTP store.
                }
                delete b.type;
                b.stream = true;
                b.prompt_cache_key ??= session;
                if (b.generate === true) {
                    delete b.generate;
                }
                if (b.generate === false) {
                    if (b.previous_response_id) {
                        return fail("previous_response_not_found");
                    }
                    if (Buffer.byteLength(JSON.stringify(b.input)) > limit) {
                        return fail("request_too_large", 413);
                    }
                    controller = new AbortController();
                    const { signal } = controller;
                    const blocked = await check(signal);
                    controller = undefined;
                    if (signal.aborted) {
                        return;
                    }
                    if (blocked) {
                        return fail(blocked === 401 ? "invalid_api_key" : "access_unavailable", blocked);
                    }
                    // A local prewarm must never issue a billable generation.
                    const id = "resp_local_" + randomUUID();
                    last = { id, items: b.input, key: b.prompt_cache_key, model: b.model };
                    send({
                        type: "response.created",
                        response: { id, model: b.model, status: "in_progress", output: [] },
                    });
                    return send({
                        type: "response.completed",
                        response: { id, model: b.model, status: "completed", output: [] },
                    });
                }
                const body = JSON.stringify(b);
                if (Buffer.byteLength(body) > limit) {
                    return fail("request_too_large", 413);
                }
                let forwardedId: string | null = null;
                controller = new AbortController();
                try {
                    const r = await fetch("http://" + host + "/v1/responses", {
                        method: "POST",
                        headers: {
                            authorization: request.headers.authorization ?? "",
                            "x-local-client": "codex",
                            "x-local-strict": String(request.headers["x-local-strict"] ?? "false"),
                            "x-local-param-policy": String(request.headers["x-local-param-policy"] ?? "default"),
                            "x-local-transport": "ws",
                            ...(request.headers["x-modelport-image-references"] === "v1" && {
                                "x-modelport-image-references": "v1",
                            }),
                            "content-type": "application/json",
                        },
                        body,
                        signal: controller.signal,
                        redirect: "error",
                    });
                    forwardedId = r.headers.get("x-request-id");
                    if (!r.ok) {
                        const data = await r.json();
                        const error = isRecord(data) && data["error"];
                        if (!isRecord(error)) {
                            throw new GatewayError("invalid_gateway_error", "Invalid gateway error");
                        }
                        return send({
                            type: "error",
                            status: r.status,
                            code: error["code"],
                            error,
                            headers: {
                                "x-request-id": forwardedId,
                                ...(r.headers.has("x-should-retry")
                                    ? { "x-should-retry": r.headers.get("x-should-retry") }
                                    : {}),
                                ...(r.headers.has("retry-after")
                                    ? { "retry-after": r.headers.get("retry-after") }
                                    : {}),
                            },
                        });
                    }
                    const output = [];
                    for await (const e of events(r.body)) {
                        if (ws.bufferedAmount > limit) {
                            ws.close(1013, "slow client");
                            return;
                        }
                        if (e.type === "response.output_item.done" && e.item) {
                            output.push(e.item);
                        }
                        if (e.type === "response.completed") {
                            if (!e.response) {
                                throw new GatewayError("missing_terminal", "Missing terminal response");
                            }
                            const items = [...b.input, ...(e.response.output?.length ? e.response.output : output)];
                            last =
                                Buffer.byteLength(JSON.stringify(items)) <= limit
                                    ? {
                                          id: e.response.id,
                                          model: b.model,
                                          key: b.prompt_cache_key,
                                          items,
                                          base: b.previous_response_id,
                                      }
                                    : undefined;
                            send(e);
                            return;
                        }
                        send(e);
                        if (e.type === "error" || e.type === "response.incomplete") {
                            return;
                        }
                    }
                    fail("upstream_stream_closed", 502, forwardedId);
                } catch {
                    fail(
                        controller.signal.aborted ? "client_cancelled" : "local_stream_error",
                        controller.signal.aborted ? 499 : 502,
                        forwardedId,
                    );
                } finally {
                    controller = undefined;
                }
            });
        });
    });
    return () => {
        clearInterval(checkSessions);
        for (const socket of pool.clients) {
            socket.terminate();
        }
        pool.close();
    };
}
