import { randomUUID } from "node:crypto";
import { GatewayError } from "../contracts/error.ts";
import type { RequestOptions } from "../contracts/request.ts";
import { requestFor } from "../contracts/request.ts";
import type { InputItem, Item, ProviderEvent, Upstream } from "../contracts/wire.ts";
import { idleClock } from "../infrastructure/idle-clock.ts";

import { type Provider, post } from "./direct.ts";
import { type Continuation, SocketChannel } from "./socket.ts";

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

async function generate(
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
        throw new GatewayError("unsupported_transport", "Unsupported transport");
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
                        throw new GatewayError(
                            code === "previous_response_not_found" ? code : "provider_failed",
                            e.type,
                        );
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
                            throw new GatewayError("missing_terminal", "Missing terminal response");
                        }
                        if (response.status && response.status !== "completed") {
                            throw new GatewayError("invalid_terminal", "Unexpected terminal status");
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
                            throw new GatewayError("missing_text", "No text deltas received");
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
                throw new GatewayError("missing_terminal", "Missing response.completed");
            } catch (err) {
                if (signal.aborted) {
                    throw signal.reason;
                }
                if (attempt || emitted || protocol !== "ws") {
                    throw err;
                }
                if (err instanceof GatewayError && err.code === "previous_response_not_found" && continuation) {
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
        throw new GatewayError("missing_terminal", "Missing response.completed");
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
            throw new GatewayError("session_busy", "Compact requires an idle conversation");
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
                throw new GatewayError("missing_compaction", "Missing compacted history");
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
            throw new GatewayError("pending_tools", "Supply all pending tool results first");
        }
        if (typeof prompt !== "string" || !prompt.trim()) {
            throw new GatewayError("invalid_prompt", "Expected a text prompt");
        }
        if (this.#options.compactAfter > 0 && this.historySize >= this.#options.compactAfter) {
            await this.compact(opts);
        }
        return this.#turn([userMessage(prompt)], opts);
    }
    async submit(results: { readonly call_id: string; readonly output: unknown }[], opts: Options = {}) {
        if (!this.#pending.length || !Array.isArray(results) || results.length !== this.#pending.length) {
            throw new GatewayError("missing_tool_result", "Expected one result per pending call");
        }
        const inputs = this.#pending.map((call) => {
            const item = results.find((i) => i.call_id === call.call_id);
            if (!item || typeof item.output !== "string") {
                throw new GatewayError("invalid_tool_result", "Invalid tool result");
            }
            return { type: "function_call_output", call_id: call.call_id, output: item.output };
        });
        return this.#turn(inputs, opts);
    }
    async #turn(input: Item[], opts: Options) {
        if (this.#busy) {
            throw new GatewayError("session_busy", "Session already in use");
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
                throw new GatewayError("invalid_call_id", "Duplicate or missing tool call ID");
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
