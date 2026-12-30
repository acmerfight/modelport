import type { Base, Body, Draft, InputItem, Item, ProviderEvent, ResponseData } from "../contracts/wire.ts";
import { fields, invalid } from "../domain/api-errors.ts";
import { failure } from "../domain/streaming.ts";

// Translate at the API boundary. Tool execution always belongs to the caller.

const nameRE = /^[A-Za-z0-9_-]{1,64}$/;
function name(value: unknown, path: string) {
    if (typeof value !== "string" || !nameRE.test(value)) {
        invalid("invalid_tool_name", path);
    }
    return value;
}
function parts(content: unknown, role: string, path: string) {
    if (typeof content === "string") {
        return content;
    }
    if (!Array.isArray(content) || !content.length) {
        invalid("invalid_content", path);
    }
    return content.map((part, j) => {
        const p = path + "[" + j + "]";
        if (part?.type === "text" && typeof part.text === "string") {
            return { type: role === "assistant" ? "output_text" : "input_text", text: part.text };
        }
        if (
            (role === "user" || role === "tool") &&
            part?.type === "image_url" &&
            typeof part.image_url?.url === "string"
        ) {
            const { url, detail = "auto" } = part.image_url;
            if (!["auto", "low", "high", "original"].includes(detail) || !url.startsWith("data:image/")) {
                invalid("unsupported_image", p + ".image_url");
            }
            return { type: "input_image", image_url: url, detail };
        }
        return invalid("unsupported_content", p);
    });
}
function history(messages: unknown) {
    if (!Array.isArray(messages) || !messages.length) {
        invalid("expected_nonempty_array", "messages");
    }
    const input: InputItem[] = [],
        pending = new Set<string>(),
        seen = new Set<string>();
    for (const [i, m] of messages.entries()) {
        const p = "messages[" + i + "]";
        if (!["developer", "system", "assistant", "user", "tool"].includes(m?.role)) {
            invalid("invalid_message_role", p + ".role");
        }
        if (m.role === "tool") {
            if (!pending.delete(m.tool_call_id)) {
                invalid("invalid_tool_history", p + ".tool_call_id");
            }
            input.push({
                type: "function_call_output",
                call_id: m.tool_call_id,
                output: parts(m.content, "tool", p + ".content"),
            });
            continue;
        }
        if (pending.size) {
            invalid("invalid_tool_history", p);
        }
        if (m.function_call != null || m.audio != null || m.refusal != null) {
            invalid("unsupported_parameter", p);
        }
        if (m.tool_calls != null && (!Array.isArray(m.tool_calls) || m.role !== "assistant")) {
            invalid("invalid_tool_calls", p + ".tool_calls");
        }
        if (m.content != null || !m.tool_calls?.length) {
            input.push({ role: m.role, content: parts(m.content, m.role, p + ".content") });
        }
        for (const [j, call] of (m.tool_calls ?? []).entries()) {
            const q = p + ".tool_calls[" + j + "]";
            if (
                call?.type !== "function" ||
                typeof call.id !== "string" ||
                !call.id ||
                seen.has(call.id) ||
                typeof call.function?.arguments !== "string"
            ) {
                invalid("invalid_tool_call", q);
            }
            seen.add(call.id);
            pending.add(call.id);
            input.push({
                type: "function_call",
                call_id: call.id,
                name: name(call.function.name, q + ".function.name"),
                arguments: call.function.arguments,
            });
        }
    }
    if (pending.size) {
        invalid("invalid_tool_history", "messages");
    }
    return input;
}
export function chatRequest(b: Body) {
    fields(b, [
        "model",
        "messages",
        "stream",
        "stream_options",
        "n",
        "tools",
        "tool_choice",
        "parallel_tool_calls",
        "reasoning_effort",
        "response_format",
        "verbosity",
        "max_tokens",
        "max_completion_tokens",
        "prompt_cache_key",
        "service_tier",
        "store",
        "user",
        "metadata",
        "safety_identifier",
        "temperature",
        "top_p",
        "frequency_penalty",
        "presence_penalty",
        "logprobs",
        "modalities",
        "stop",
    ]);
    if (b.n != null && b.n !== 1) {
        invalid("only_one_choice_supported", "n");
    }
    if (b.store != null && b.store !== false) {
        invalid("unsupported_parameter", "store");
    }
    for (const k of ["frequency_penalty", "presence_penalty"]) {
        if (b[k] != null && b[k] !== 0) {
            invalid("unsupported_parameter", k);
        }
    }
    if (b.logprobs != null && b.logprobs !== false) {
        invalid("unsupported_parameter", "logprobs");
    }
    if (b.stop != null && !(Array.isArray(b.stop) && !b.stop.length)) {
        invalid("unsupported_parameter", "stop");
    }
    if (b.modalities != null && JSON.stringify(b.modalities) !== '["text"]') {
        invalid("unsupported_parameter", "modalities");
    }
    if (b.stream_options != null) {
        fields(b.stream_options, ["include_usage"], "stream_options.");
        if (
            !b.stream ||
            (b.stream_options.include_usage != null && typeof b.stream_options.include_usage !== "boolean")
        ) {
            invalid("invalid_stream_options", "stream_options");
        }
    }
    if (b.max_tokens != null && b.max_completion_tokens != null) {
        invalid("conflicting_parameters", "max_tokens");
    }
    const max = b.max_completion_tokens ?? b.max_tokens;
    if (max != null && (!Number.isSafeInteger(max) || max <= 0)) {
        invalid("invalid_value", b.max_completion_tokens != null ? "max_completion_tokens" : "max_tokens");
    }
    const req: Draft<Body> = { model: b.model, input: history(b.messages), max_output_tokens: max };
    for (const k of [
        "stream",
        "parallel_tool_calls",
        "service_tier",
        "prompt_cache_key",
        "metadata",
        "user",
        "safety_identifier",
        "temperature",
        "top_p",
    ]) {
        if (b[k] != null) {
            req[k] = b[k];
        }
    }
    if (b.reasoning_effort != null) {
        req.reasoning = { effort: b.reasoning_effort };
    }
    const names = new Set<string>();
    if (b.tools != null) {
        if (!Array.isArray(b.tools)) {
            invalid("invalid_tools", "tools");
        }
        req.tools = b.tools.map((t, i) => {
            const p = "tools[" + i + "]";
            if (t?.type !== "function") {
                invalid("unsupported_tool", p + ".type");
            }
            fields(t.function, ["name", "description", "parameters", "strict"], p + ".function.");
            const n = name(t.function.name, p + ".function.name");
            if (names.has(n)) {
                invalid("duplicate_tool", p);
            }
            names.add(n);
            return { type: "function", ...t.function, strict: t.function.strict ?? false };
        });
    }
    if (names.size && req.parallel_tool_calls == null) {
        req.parallel_tool_calls = true;
    }
    if (b.tool_choice != null) {
        const choice = b.tool_choice;
        if (
            typeof choice !== "string" &&
            choice.type === "function" &&
            choice.function &&
            names.has(choice.function.name)
        ) {
            req.tool_choice = { type: "function", name: choice.function.name };
        } else if (
            (typeof choice === "string" && ["none", "auto"].includes(choice)) ||
            (choice === "required" && names.size)
        ) {
            req.tool_choice = choice;
        } else {
            invalid("invalid_tool_choice", "tool_choice");
        }
    }
    const text: Draft<NonNullable<Body["text"]>> = {};
    if (b.verbosity != null) {
        text.verbosity = b.verbosity;
    }
    const f = b.response_format;
    if (f != null) {
        if (f.type === "json_schema") {
            fields(f.json_schema, ["name", "description", "schema", "strict"], "response_format.json_schema.");
            name(f.json_schema.name, "response_format.json_schema.name");
            text.format = { type: f.type, ...f.json_schema };
        } else if (["text", "json_object"].includes(f.type)) {
            text.format = { type: f.type };
        } else {
            invalid("invalid_response_format", "response_format");
        }
    }
    if (Object.keys(text).length) {
        req.text = text;
    }
    return req;
}

function usage(u?: ResponseData["usage"]) {
    if (!u) {
        return undefined;
    }
    const result: Record<string, unknown> = {
        prompt_tokens: u.input_tokens,
        completion_tokens: u.output_tokens,
        total_tokens: u.total_tokens ?? Number(u.input_tokens) + Number(u.output_tokens),
    };
    if (u.input_tokens_details) {
        result["prompt_tokens_details"] = { ...u.input_tokens_details };
    }
    if (u.output_tokens_details) {
        result["completion_tokens_details"] = { ...u.output_tokens_details };
    }
    return result;
}
function reason(response: ResponseData, tools: number) {
    if (response.incomplete_details?.reason === "content_filter") {
        return "content_filter";
    }
    if (response.status === "incomplete" || response.incomplete_details?.reason === "max_output_tokens") {
        return "length";
    }
    return tools ? "tool_calls" : "stop";
}
function tool(item: Item) {
    if (!item.call_id || !item.name) {
        throw failure("invalid_upstream_tool");
    }
    return {
        id: item.call_id,
        type: "function",
        function: { name: item.name, arguments: item.arguments ?? "" },
    };
}
function* textParts(item: Item): Generator<["content" | "refusal", string | undefined]> {
    if (item.type !== "message") {
        return;
    }
    for (const part of item.content ?? []) {
        if (part.type === "output_text") {
            yield ["content", part.text];
        }
        if (part.type === "refusal") {
            yield ["refusal", part.refusal];
        }
    }
}
export function chatResponse(response: ResponseData, base: Base) {
    const message: Draft<{
            readonly role: string;
            readonly content: string | null;
            readonly refusal: string | null;
            readonly tool_calls?: readonly ReturnType<typeof tool>[];
        }> = { role: "assistant", content: null, refusal: null },
        calls = [];
    for (const item of response.output ?? []) {
        if (item.type === "function_call") {
            calls.push(tool(item));
        }
        for (const [field, value] of textParts(item)) {
            message[field] = (message[field] ?? "") + value;
        }
    }
    if (calls.length) {
        message.tool_calls = calls;
    }
    return {
        ...base,
        object: "chat.completion",
        choices: [{ index: 0, message, logprobs: null, finish_reason: reason(response, calls.length) }],
        usage: usage(response.usage),
    };
}

// The Responses output_index includes reasoning and text. Chat tool indexes do not.
export function chatStream(base: Base, includeUsage: boolean | undefined) {
    let started = false;
    const tools = new Map<number, Draft<{ readonly index: number; readonly arguments: string }>>(),
        emitted = new Map<string, boolean>();
    function chunk(delta: unknown, finish_reason: string | null = null) {
        return {
            ...base,
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta, finish_reason, logprobs: null }],
            ...(includeUsage ? { usage: null } : {}),
        };
    }
    function* addTool(key: number, item: Item) {
        if (tools.has(key)) {
            return;
        }
        const index = tools.size;
        const t = tool(item);
        tools.set(key, { index, arguments: t.function.arguments });
        yield chunk({ tool_calls: [{ index, ...t }] });
    }
    function* args(key: number, value: unknown, full = false) {
        const t = tools.get(key);
        if (!t || typeof value !== "string") {
            throw failure("invalid_tool_delta");
        }
        if (full) {
            if (!value.startsWith(t.arguments)) {
                throw failure("inconsistent_tool_arguments");
            }
            value = value.slice(t.arguments.length);
        }
        if (value) {
            t.arguments += value;
            yield chunk({ tool_calls: [{ index: t.index, function: { arguments: value } }] });
        }
    }
    function* completeItem(item: Item, key: number) {
        if (item.type === "function_call") {
            yield* addTool(key, item);
            if (item.arguments != null) {
                yield* args(key, item.arguments, true);
            }
        }
        let i = 0;
        for (const [field, value] of textParts(item)) {
            const part = key + ":" + i++;
            if (!emitted.has(part) && value) {
                emitted.set(part, true);
                yield chunk({ [field]: value });
            }
        }
    }
    return function* convert(e: ProviderEvent) {
        const key = e.output_index ?? 0;
        if (!started) {
            started = true;
            yield chunk({ role: "assistant", content: "" });
        }
        if (e.type === "response.output_text.delta" || e.type === "response.refusal.delta") {
            const field = e.type === "response.refusal.delta" ? "refusal" : "content";
            emitted.set(key + ":" + (e.content_index ?? 0), true);
            yield chunk({ [field]: e.delta });
        } else if (e.type === "response.output_item.added" && e.item?.type === "function_call") {
            yield* addTool(key, e.item);
        } else if (e.type === "response.function_call_arguments.delta") {
            yield* args(key, e.delta);
        } else if (e.type === "response.function_call_arguments.done") {
            yield* args(key, e.arguments, true);
        } else if (e.type === "response.output_item.done") {
            if (!e.item) {
                throw failure("invalid_upstream_item");
            }
            yield* completeItem(e.item, key);
        } else if (e.type === "response.completed" || e.type === "response.incomplete") {
            if (!e.response) {
                throw failure("invalid_upstream_response");
            }
            for (const [i, item] of (e.response.output ?? []).entries()) {
                yield* completeItem(item, i);
            }
            yield chunk({}, reason(e.response, tools.size));
            if (includeUsage && e.response.usage) {
                yield { ...base, object: "chat.completion.chunk", choices: [], usage: usage(e.response.usage) };
            }
        }
    };
}
