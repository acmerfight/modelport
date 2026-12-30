import type { Base, Body, Draft, InputItem, Item, ProviderEvent, ResponseData } from "../contracts/wire.ts";
import type { errorBody } from "../domain/api-errors.ts";
import { fields, invalid } from "../domain/api-errors.ts";
import { failure } from "../domain/streaming.ts";

function systemText(value: unknown) {
    const content = parts(value, "developer");
    return typeof content === "string" ? content : content.map((p) => p.text).join("\n");
}

// Anthropic Messages interoperability subset. All generation still runs on
// the selected local model. No built-in agent tools or provider-side memory.

function parts(value: unknown, role: string) {
    if (typeof value === "string") {
        return value;
    }
    if (!Array.isArray(value) || !value.length) {
        invalid("invalid_content", "messages");
    }
    return value.map((p) => {
        if (p?.type === "text" && typeof p.text === "string") {
            return { type: role === "assistant" ? "output_text" : "input_text", text: p.text };
        }
        if (role === "user" && p?.type === "image" && p.source?.type === "base64") {
            return { type: "input_image", image_url: "data:" + p.source.media_type + ";base64," + p.source.data };
        }
        return invalid("unsupported_content", "messages");
    });
}
export function messagesRequest(b: Body) {
    fields(b, [
        "model",
        "max_tokens",
        "messages",
        "system",
        "tools",
        "tool_choice",
        "stream",
        "temperature",
        "top_p",
        "metadata",
        "thinking",
        "output_config",
    ]);
    if (!Number.isSafeInteger(b.max_tokens) || b.max_tokens == null || b.max_tokens <= 0) {
        invalid("invalid_value", "max_tokens");
    }
    if (!Array.isArray(b.messages) || !b.messages.length) {
        invalid("invalid_type", "messages");
    }
    if (b.thinking != null && b.thinking.type !== "disabled") {
        invalid("unsupported_parameter", "thinking");
    }
    const input: InputItem[] = [];
    for (const m of b.messages) {
        // Claude Code sends environment updates inline. Preserve order and
        // accept only textual instructions, never promote a tool result.
        if (m?.role === "system") {
            input.push({ role: "developer", content: parts(m.content, "developer") });
            continue;
        }
        if (!["user", "assistant"].includes(m?.role)) {
            invalid("invalid_message_role", "messages");
        }
        if (typeof m.content === "string") {
            input.push({ role: m.role, content: m.content });
            continue;
        }
        if (!Array.isArray(m.content) || !m.content.length) {
            invalid("invalid_content", "messages");
        }
        let buffer: unknown[] = [];
        function flush() {
            if (buffer.length) {
                input.push({ role: m.role, content: parts(buffer, m.role) });
            }
            buffer = [];
        }
        for (const c of m.content) {
            if (c?.type === "tool_use" && m.role === "assistant") {
                flush();
                input.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.input) });
            } else if (c?.type === "tool_result" && m.role === "user") {
                flush();
                const output = parts(c.content ?? "", "user");
                input.push({
                    type: "function_call_output",
                    call_id: c.tool_use_id,
                    output: c.is_error
                        ? [
                              { type: "input_text", text: "Tool returned an error:" },
                              ...(typeof output === "string" ? [{ type: "input_text", text: output }] : output),
                          ]
                        : output,
                });
            } else {
                buffer.push(c);
            }
        }
        flush();
    }
    const req: Draft<Body> = { model: b.model, max_output_tokens: b.max_tokens, input };
    for (const k of ["stream", "temperature", "top_p", "metadata"]) {
        if (b[k] != null) {
            req[k] = b[k];
        }
    }
    if (b.system != null) {
        req.instructions = typeof b.system === "string" ? b.system : systemText(b.system);
    }
    if (b.output_config != null) {
        fields(b.output_config, ["effort"], "output_config.");
        if (b.output_config.effort) {
            req.reasoning = { effort: b.output_config.effort };
        }
    }
    if (b.tools != null) {
        if (!Array.isArray(b.tools)) {
            invalid("invalid_type", "tools");
        }
        req.tools = b.tools.map((t) => {
            if (!t?.input_schema || typeof t.name !== "string" || (t.type && t.type !== "custom")) {
                invalid("unsupported_tool", "tools");
            }
            return {
                type: "function",
                name: t.name,
                parameters: t.input_schema,
                description: t.description,
                strict: t.strict ?? false,
            };
        });
    }
    if (b.tool_choice != null) {
        const c = b.tool_choice;
        if (typeof c === "string") {
            invalid("invalid_tool_choice", "tool_choice");
        }
        if (c.type === "tool") {
            req.tool_choice = { type: "function", name: c.name };
        } else if (["auto", "any", "none"].includes(c.type)) {
            req.tool_choice = c.type === "any" ? "required" : c.type;
        } else {
            invalid("invalid_tool_choice", "tool_choice");
        }
        if (typeof c.disable_parallel_tool_use === "boolean") {
            req.parallel_tool_calls = !c.disable_parallel_tool_use;
        }
    }
    return req;
}
function usage(u?: ResponseData["usage"]) {
    const cached = u?.input_tokens_details?.cached_tokens ?? 0;
    const written = u?.input_tokens_details?.cache_write_tokens ?? 0;
    return {
        input_tokens: Math.max(0, (u?.input_tokens ?? 0) - cached - written),
        cache_read_input_tokens: cached,
        cache_creation_input_tokens: written,
        output_tokens: u?.output_tokens ?? 0,
    };
}
function stop(r: ResponseData) {
    if (r.status === "incomplete") {
        return r.incomplete_details?.reason === "content_filter" ? "refusal" : "max_tokens";
    }
    return r.output.some((i) => i.type === "function_call") ? "tool_use" : "end_turn";
}
function message(base: Base) {
    const content: Record<string, unknown>[] = [];
    return {
        id: "msg_" + base.id.slice(9),
        model: base.model,
        type: "message",
        role: "assistant",
        content,
        stop_reason: null,
        stop_sequence: null,
        usage: usage(),
    };
}
export function messagesResponse(r: ResponseData, base: Base) {
    const result = message(base);
    for (const item of r.output) {
        if (item.type === "message") {
            for (const c of item.content ?? []) {
                if (c.type === "output_text" || c.type === "refusal") {
                    result.content.push({ type: "text", text: c.text ?? c.refusal });
                }
            }
        }
        if (item.type === "function_call") {
            let args: unknown;
            try {
                args = JSON.parse(item.arguments ?? "");
            } catch {
                if (r.status === "incomplete") {
                    continue;
                }
                throw failure("invalid_upstream_tool");
            }
            result.content.push({ type: "tool_use", id: item.call_id, name: item.name, input: args });
        }
    }
    return { ...result, stop_reason: stop(r), usage: usage(r.usage) };
}
export function messagesStream(base: Base) {
    let started = false;
    const blocks = new Map<
        number | string,
        Draft<{ readonly index: number; readonly content: string; readonly type: string; readonly closed: boolean }>
    >();
    function* add(key: number | string, content_block: { readonly type: string; readonly [k: string]: unknown }) {
        if (blocks.has(key)) {
            return;
        }
        const index = blocks.size;
        blocks.set(key, { index, content: "", type: content_block.type, closed: false });
        yield { type: "content_block_start", index, content_block };
    }
    function* append(key: number | string, value: string | undefined, final = false) {
        const b = blocks.get(key);
        if (!b || b.closed || !value) {
            return;
        }
        if (final) {
            if (!value.startsWith(b.content)) {
                throw failure("inconsistent_stream");
            }
            value = value.slice(b.content.length);
        }
        if (!value) {
            return;
        }
        b.content += value;
        const delta =
            b.type === "text" ? { type: "text_delta", text: value } : { type: "input_json_delta", partial_json: value };
        yield { type: "content_block_delta", index: b.index, delta };
    }
    function* close(key: number | string) {
        const b = blocks.get(key);
        if (b && !b.closed) {
            b.closed = true;
            yield { type: "content_block_stop", index: b.index };
        }
    }
    function* item(i: Item, key: number, final: boolean) {
        if (i.type === "function_call") {
            yield* add(key, { type: "tool_use", name: i.name, id: i.call_id, input: {} });
            if (final) {
                yield* append(key, i.arguments, true);
                yield* close(key);
            }
        } else if (i.type === "message" && final) {
            for (const [j, c] of (i.content ?? []).entries()) {
                if (!["output_text", "refusal"].includes(c.type)) {
                    continue;
                }
                const k = key + ":" + j;
                yield* add(k, { type: "text", text: "" });
                yield* append(k, c.text ?? c.refusal, true);
                yield* close(k);
            }
        }
    }
    return function* convert(e: ProviderEvent) {
        if (!started) {
            started = true;
            yield { type: "message_start", message: message(base) };
        }
        const key = e.output_index ?? 0;
        if (e.type === "response.output_item.added" || e.type === "response.output_item.done") {
            if (!e.item) {
                throw failure("invalid_upstream_item");
            }
            yield* item(e.item, key, e.type.endsWith(".done"));
        }
        if (e.type === "response.function_call_arguments.delta") {
            yield* append(key, e.delta);
        }
        if (e.type === "response.output_text.delta" || e.type === "response.refusal.delta") {
            const k = key + ":" + (e.content_index ?? 0);
            yield* add(k, { type: "text", text: "" });
            yield* append(k, e.delta);
        }
        if (e.type === "response.completed" || e.type === "response.incomplete") {
            if (!e.response) {
                throw failure("invalid_upstream_response");
            }
            for (const [i, x] of e.response.output.entries()) {
                yield* item(x, i, true);
            }
            for (const key of blocks.keys()) {
                yield* close(key);
            }
            yield {
                type: "message_delta",
                delta: { stop_reason: stop(e.response), stop_sequence: null },
                usage: usage(e.response.usage),
            };
            yield { type: "message_stop" };
        }
    };
}
export function messagesError(status: number, result: ReturnType<typeof errorBody>, id: string) {
    const type =
        {
            401: "authentication_error",
            402: "billing_error",
            403: "permission_error",
            404: "not_found_error",
            413: "request_too_large",
            429: "rate_limit_error",
            503: "overloaded_error",
        }[status] ?? (status >= 500 ? "api_error" : "invalid_request_error");
    return { type: "error", error: { type, message: result.error.message }, request_id: id };
}
