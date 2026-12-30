import { GatewayError } from "../contracts/error.ts";
import { openSocket } from "../contracts/network.ts";
import type { Item, ProviderEvent, Upstream } from "../contracts/wire.ts";

import { endpoint, type Provider, sessionHeaders } from "./direct.ts";
export type Continuation = { readonly previous_response_id: string; readonly input: readonly Item[] };
// Codex v2's first frame can be a warmup. Send a full generating frame directly.
function websocketRequest({ headers, body }: Upstream) {
    const handshake: Record<string, string> = { ...headers, "openai-beta": "responses_websockets=2026-02-06" };
    for (const k of ["accept", "content-type", "content-encoding", "x-openai-internal-codex-responses-lite"]) {
        delete handshake[k];
    }
    const metadata = {
        ...body.client_metadata,
        ws_request_header_x_openai_internal_codex_responses_lite: "true",
        "x-codex-ws-stream-request-start-ms": String(Date.now()),
    };
    return { headers: handshake, frame: { type: "response.create", ...body, client_metadata: metadata } };
}

// One transport per conversation. Never retry a submitted generation on a generic disconnect.
export class SocketChannel {
    #connect: NonNullable<Provider["socket"]>;
    constructor(provider?: Provider) {
        this.#connect = provider?.socket ?? ((url, options) => openSocket(url, options));
    }

    socket: WebSocket | undefined;
    connections = 0;
    #interrupt: (() => void) | undefined;
    close() {
        const ws = this.socket;
        this.socket = undefined;
        this.#interrupt?.();
        this.#interrupt = undefined;
        if (ws) {
            ws.onclose = ws.onmessage = ws.onerror = ws.onopen = null;
            ws.close();
        }
    }
    async *send(request: Upstream, continuation: Continuation | undefined, signal: AbortSignal) {
        const { headers, frame } = websocketRequest(request);
        signal.throwIfAborted();
        const reuse = this.socket?.readyState === 1;
        if (!reuse) {
            this.close();
            this.socket = this.#connect(endpoint.replace("https:", "wss:"), {
                headers: { ...headers, ...sessionHeaders() },
            });
            this.connections++;
        } else if (continuation) {
            Object.assign(frame, continuation);
        }
        const ws = this.socket;
        if (!ws) {
            throw new GatewayError("socket_missing", "Missing socket");
        }
        let ended = false,
            complete = false,
            submitted = false,
            abort: () => void = () => {},
            interrupt: (() => void) | undefined;
        const stream = new ReadableStream<ProviderEvent>({
            start(controller) {
                function fail(err: Error) {
                    if (ended) {
                        return;
                    }
                    ended = true;
                    controller.error(submitted ? err : Object.assign(err, { beforeSend: true }));
                }
                interrupt = () => fail(new GatewayError("socket_closed", "WebSocket disconnected by client"));
                abort = () => fail(new GatewayError("socket_cancelled", "Request cancelled or timed out"));
                signal.addEventListener("abort", abort, { once: true });
                ws.binaryType = "arraybuffer";
                ws.onmessage = ({ data }) => {
                    if (ended) {
                        return;
                    }
                    try {
                        const item = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
                        controller.enqueue(item);
                        if (item.type === "response.completed") {
                            ended = true;
                            controller.close();
                        }
                    } catch {
                        fail(new GatewayError("invalid_upstream_event", "Invalid WebSocket event"));
                    }
                };
                ws.onclose = () => fail(new GatewayError("socket_incomplete", "WebSocket closed before completion"));
                ws.onerror = () => fail(new GatewayError("socket_connect_failed", "WebSocket connection failed"));
                const send = () => {
                    if (ended) {
                        return;
                    }
                    frame.client_metadata["x-codex-ws-stream-request-start-ms"] = String(Date.now());
                    try {
                        ws.send(JSON.stringify(frame));
                        submitted = true;
                    } catch {
                        fail(new GatewayError("socket_send_failed", "WebSocket send failed"));
                    }
                };
                if (reuse) {
                    send();
                } else {
                    ws.onopen = send;
                }
            },
            cancel() {
                ended = true;
            },
        });
        this.#interrupt = interrupt;
        try {
            for await (const e of stream) {
                if (this.socket !== ws) {
                    throw new GatewayError("socket_closed", "WebSocket disconnected by client");
                }
                if (e.type === "response.completed") {
                    complete = true;
                }
                yield e;
            }
        } finally {
            signal.removeEventListener("abort", abort);
            if (this.#interrupt === interrupt) {
                this.#interrupt = undefined;
            }
            if (!complete && this.socket === ws) {
                this.close();
            }
        }
    }
}
