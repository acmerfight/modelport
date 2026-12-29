import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { safeParameter } from "./api-errors.mts";
import { events } from "./contracts/events.mts";
import { openSocket } from "./contracts/network.mts";
import type { RequestOptions } from "./contracts/request.mts";
import { client, requestFor } from "./contracts/request.mts";
import type { InputItem, Item, ProviderEvent, Upstream } from "./contracts/wire.mts";
import { isRecord } from "./contracts/wire.mts";
import { failure, idleClock } from "./streaming.mts";

export type Provider = {
    readonly http?: (
        url: string,
        options: RequestInit & { readonly headers: Record<string, string> },
    ) => Promise<Response>;
    readonly socket?: (url: string, options: { readonly headers: Record<string, string> }) => WebSocket;
};
type Continuation = { readonly previous_response_id: string; readonly input: Item[] };
type Options = RequestOptions & {
    readonly channel?: SocketChannel;
    readonly provider?: Provider | undefined;
    readonly continuation?: Continuation | undefined;
    readonly onText?: (text: string) => void;
    readonly onEvent?: (e: ProviderEvent) => unknown;
    readonly signal?: AbortSignal | undefined;
    readonly idleMs?: number;
    readonly transport?: string;
    readonly model?: string;
    readonly compactAfter?: number;
};

// Standalone, local-only ChatGPT Responses experiment. No CLI subprocess.

const endpoint = "https://chatgpt.com/backend-api/codex/responses";

export { events, requestFor };

function sessionHeaders(expected?: string) {
    const home = process.env["CODEX_HOME"] || join(homedir(), ".codex");
    let auth: unknown;
    try {
        auth = JSON.parse(readFileSync(join(home, "auth.json"), "utf8"));
    } catch {
        throw failure("upstream_authentication_failed", 503);
    }
    if (!isRecord(auth) || (auth["auth_mode"] && auth["auth_mode"] !== "chatgpt") || !isRecord(auth["tokens"])) {
        throw failure("upstream_authentication_failed", 503);
    }
    const token = auth["tokens"]["access_token"],
        account = auth["tokens"]["account_id"];
    if (typeof token !== "string" || !token || (account != null && typeof account !== "string")) {
        throw failure("upstream_authentication_failed", 503);
    }
    if (expected && (!account || accountKey(account) !== expected)) {
        throw failure("account_changed", 409);
    }
    return {
        authorization: "Bearer " + token,
        ...(account ? { "chatgpt-account-id": account } : {}),
    };
}

const accountKey = (id: string) => createHash("sha256").update(id).digest("hex");
export function currentAccount() {
    const id = sessionHeaders()["chatgpt-account-id"];
    if (!id) {
        throw Error("Cannot bind the gateway without a local account");
    }
    return accountKey(id);
}
export async function fetchModelCatalog(version: string) {
    const url = new URL("models", endpoint);
    url.searchParams.set("client_version", version);
    const response = await fetch(url, {
        headers: {
            ...sessionHeaders(),
            accept: "application/json",
            "user-agent": client + "/1.0",
            originator: client,
        },
        redirect: "error",
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
        throw new Error("Model catalog HTTP " + response.status);
    }
    return response.json();
}

export function codexBody(body: unknown) {
    return zstdCompressSync(Buffer.from(JSON.stringify(body)));
}

export async function post(
    { headers, body, expectedAccount }: Upstream,
    signal?: AbortSignal,
    touch?: () => void,
    onHeaders?: (h: Headers) => void,
    provider?: Provider,
) {
    const response = await (provider?.http ?? fetch)(endpoint, {
        method: "POST",
        headers: { ...headers, ...sessionHeaders(expectedAccount) },
        body: codexBody(body),
        redirect: "error",
        signal: signal ?? null,
    });
    return codexResponse(response, touch, onHeaders);
}

export async function codexResponse(response: Response, touch?: () => void, onHeaders?: (h: Headers) => void) {
    touch?.();
    onHeaders?.(response.headers);
    if (!response.ok) {
        let detail = "",
            param = null;
        try {
            const obj = await response.json();
            param = safeParameter(obj?.error?.param);
            const code = obj?.error?.code || obj?.error?.type;
            if (/^[a-z_]{1,60}$/.test(code || "")) {
                detail = " " + code;
            }
        } catch {}
        throw Object.assign(failure(detail.trim() || "upstream_http_" + response.status, response.status), {
            param,
        });
    }
    return events(response.body, touch);
}

// Codex v2's first frame can be a warmup. Send a full generating frame directly.
export function websocketRequest({ headers, body }: Upstream) {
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
            throw new Error("Missing socket");
        }
        let ended = false,
            complete = false,
            submitted = false,
            abort: () => void = () => {},
            interrupt: (() => void) | undefined;
        const stream = new ReadableStream<ProviderEvent>({
            start(controller) {
                function fail(err: Error & { beforeSend?: boolean }) {
                    if (ended) {
                        return;
                    }
                    ended = true;
                    if (!submitted) {
                        err.beforeSend = true;
                    }
                    controller.error(err);
                }
                interrupt = () => fail(new Error("WebSocket disconnected by client"));
                abort = () => fail(new Error("Request cancelled or timed out"));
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
                        fail(new Error("Invalid WebSocket event"));
                    }
                };
                ws.onclose = () => fail(new Error("WebSocket closed before completion"));
                ws.onerror = () => fail(new Error("WebSocket connection failed"));
                const send = () => {
                    if (ended) {
                        return;
                    }
                    frame.client_metadata["x-codex-ws-stream-request-start-ms"] = String(Date.now());
                    try {
                        ws.send(JSON.stringify(frame));
                        submitted = true;
                    } catch {
                        fail(new Error("WebSocket send failed"));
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
                    throw new Error("WebSocket disconnected by client");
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

export async function generate(
    request: Upstream,
    {
        channel,
        provider,
        continuation,
        onText = () => {},
        onEvent = () => {},
        signal,
        idleMs,
        transport = "sse",
    }: Options = {},
) {
    if (!["sse", "ws", "auto"].includes(transport)) {
        throw new Error("Unsupported transport");
    }
    const clock = idleClock(idleMs, signal);
    signal = clock.signal;
    const socket = channel ?? new SocketChannel(provider);
    let protocol = transport === "auto" ? "ws" : transport;
    let emitted = false;
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            const parts = new Map<number, Item>();
            let text = "";
            try {
                const source =
                    protocol === "ws"
                        ? socket.send(request, continuation, signal)
                        : await post(request, signal, clock.touch, undefined, provider);
                for await (const e of source) {
                    clock.touch();
                    const code = e.error?.code ?? e.response?.error?.code ?? e.code;
                    if (["response.failed", "response.incomplete", "error"].includes(e.type)) {
                        const err: Error & { stale?: boolean } = new Error(e.type);
                        if (code === "previous_response_not_found") {
                            err.stale = true;
                        }
                        throw err;
                    }
                    emitted = true;
                    await onEvent(e);
                    if (e.type === "response.output_text.delta") {
                        text += e.delta;
                        onText(e.delta ?? "");
                    }
                    if (e.type === "response.output_item.done" && e.item) {
                        parts.set(e.output_index ?? parts.size, e.item);
                    }
                    if (e.type === "response.completed") {
                        const response = e.response;
                        if (!response) {
                            throw Error("Missing terminal response");
                        }
                        if (response.status && response.status !== "completed") {
                            throw new Error("Unexpected terminal status");
                        }
                        const output = response.output?.length ? response.output : [...parts.values()];
                        const calls = output.filter(
                            (i): i is Item & { readonly call_id: string } => i.type === "function_call",
                        );
                        if (!text) {
                            text = output
                                .filter((i) => i.type === "message")
                                .flatMap((i) => i.content ?? [])
                                .filter((c) => c.type === "output_text")
                                .map((c) => c.text)
                                .join("");
                        }
                        if (
                            !text &&
                            !calls.length &&
                            !output.some((i) => ["compaction", "custom_tool_call"].includes(i.type))
                        ) {
                            throw new Error("No text deltas received");
                        }
                        return {
                            text,
                            output,
                            calls,
                            id: response.id,
                            model: response.model,
                            usage: response.usage,
                            transport: protocol,
                        };
                    }
                }
                throw new Error("Missing response.completed");
            } catch (err) {
                if (signal.aborted) {
                    throw signal.reason;
                }
                if (attempt || emitted || protocol !== "ws") {
                    throw err;
                }
                if (err instanceof Error && "stale" in err && err.stale && continuation) {
                    socket.close();
                    continuation = undefined;
                    continue;
                }
                if (err instanceof Error && "beforeSend" in err && err.beforeSend && transport === "auto") {
                    protocol = "sse";
                    continue;
                }
                throw err;
            }
        }
        throw Error("Missing response.completed");
    } finally {
        clock.stop();
        if (!channel) {
            socket.close();
        }
    }
}

export async function ask(prompt: string, opts: Options = {}) {
    return generate(requestFor(prompt, opts.model, opts), opts);
}

const userMessage = (text: string) => ({
    type: "message",
    id: randomUUID(),
    role: "user",
    content: [{ type: "input_text", text }],
});
export class Session {
    #channel;
    #provider;
    #id = randomUUID();
    #history: InputItem[] = [];
    #prefix;
    #options;
    #previous: string | undefined;
    #busy = false;
    #pending: (Item & { readonly call_id: string })[] = [];
    #consumed = new Set<string>();
    constructor({
        model = "gpt-6-astra",
        transport = "auto",
        effort = "low",
        tools = [],
        instructions,
        compactAfter = 0,
        provider,
    }: Options = {}) {
        if (!instructions && tools.length) {
            instructions = "Use the provided functions when appropriate. Do not invent tool results.";
        }
        this.#provider = provider;
        this.#channel = new SocketChannel(provider);
        this.#options = { model, transport, effort, compactAfter };
        this.#prefix = requestFor("", model, {
            id: this.#id,
            tools: structuredClone(tools),
            instructions,
        }).body.input.slice(0, -1);
    }
    get connections() {
        return this.#channel.connections;
    }
    get historySize() {
        return this.#history.length;
    }
    get pending() {
        return structuredClone(this.#pending);
    }
    disconnect() {
        this.#previous = undefined;
        this.#channel.close();
    }
    #request(extra: InputItem[] = []) {
        return requestFor("", this.#options.model, {
            ...this.#options,
            id: this.#id,
            input:
                this.#history[0]?.type === "compaction"
                    ? [this.#history[0], ...this.#prefix, ...this.#history.slice(1), ...extra]
                    : [...this.#prefix, ...this.#history, ...extra],
        });
    }
    async compact({ signal }: Options = {}) {
        if (this.#busy || this.#pending.length || !this.#history.length) {
            throw new Error("Compact requires an idle conversation");
        }
        this.#busy = true;
        try {
            const before = this.historySize;
            const result = await generate(this.#request([{ type: "compaction_trigger" }]), {
                signal,
                provider: this.#provider,
            });
            const compacted = result.output.filter((i) => i.type === "compaction");
            if (compacted.length !== 1) {
                throw new Error("Missing compacted history");
            }
            // A compact transcript replaces old history. Static developer context is reattached exactly once.
            this.#history = compacted;
            this.disconnect();
            return { before, after: this.historySize, usage: result.usage };
        } finally {
            this.#busy = false;
        }
    }
    async send(prompt: string, opts: Options = {}) {
        if (this.#pending.length) {
            throw new Error("Supply all pending tool results first");
        }
        if (typeof prompt !== "string" || !prompt.trim()) {
            throw new Error("Expected a text prompt");
        }
        if (this.#options.compactAfter > 0 && this.historySize >= this.#options.compactAfter) {
            await this.compact(opts);
        }
        return this.#turn([userMessage(prompt)], opts);
    }
    async submit(results: { readonly call_id: string; readonly output: unknown }[], opts: Options = {}) {
        if (!this.#pending.length || !Array.isArray(results) || results.length !== this.#pending.length) {
            throw new Error("Expected one result per pending call");
        }
        const inputs = this.#pending.map((call) => {
            const item = results.find((i) => i.call_id === call.call_id);
            if (!item || typeof item.output !== "string") {
                throw new Error("Invalid tool result");
            }
            return { type: "function_call_output", call_id: call.call_id, output: item.output };
        });
        return this.#turn(inputs, opts);
    }
    async #turn(input: Item[], opts: Options) {
        if (this.#busy) {
            throw new Error("Session already in use");
        }
        this.#busy = true;
        try {
            const continuation = this.#previous ? { previous_response_id: this.#previous, input } : undefined;
            const r = await generate(this.#request(input), {
                ...opts,
                transport: this.#options.transport,
                channel: this.#channel,
                provider: this.#provider,
                continuation,
            });
            const ids = r.calls.map((i) => i.call_id);
            if (ids.some((id) => !id || this.#consumed.has(id)) || new Set(ids).size !== ids.length) {
                throw new Error("Duplicate or missing tool call ID");
            }
            for (const id of ids) {
                this.#consumed.add(id);
            }
            const output = r.output.length
                ? r.output
                : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: r.text }] }];
            this.#history.push(...input, ...structuredClone(output));
            this.#pending = structuredClone(r.calls);
            this.#previous = r.transport === "ws" ? r.id : undefined;
            return r;
        } catch (e) {
            this.disconnect();
            throw e;
        } finally {
            this.#busy = false;
        }
    }
}

if (import.meta.main) {
    try {
        const transport = process.argv[2] === "--ws" ? "ws" : "sse";
        const prompt = process.argv
            .slice(transport === "ws" ? 3 : 2)
            .join(" ")
            .trim();
        if (!prompt) {
            throw new Error('Usage: node direct.mts [--ws] "question"');
        }
        const result = await ask(prompt, { transport, onText: (t) => process.stdout.write(t) });
        console.log();
        console.error(
            "%s response.completed model=%s tokens=%s",
            result.transport,
            result.model,
            result.usage?.total_tokens ?? "unreported",
        );
    } catch (e) {
        console.error(e instanceof Error ? e.message : String(e));
        process.exitCode = 1;
    }
}
