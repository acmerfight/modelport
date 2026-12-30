import { requestFor } from "../contracts/request.ts";
import type { Body, InputItem, Model, Part } from "../contracts/wire.ts";
import { fields, invalid } from "../domain/api-errors.ts";
import { stabilizePrefix } from "../service/affinity.ts";

// Responses HTTP/SSE. Never copy incoming credentials, arbitrary headers or client identity.

const optional = ["metadata", "user", "safety_identifier", "client_metadata"];
export function validate(body: Body, strict: boolean, compact: boolean) {
    const shared = [
        "model",
        "input",
        "instructions",
        "prompt_cache_key",
        "previous_response_id",
        "service_tier",
        "reasoning",
        "stream",
    ];
    const allowed = compact
        ? shared
        : [
              ...shared,
              ...optional,
              "background",
              "conversation",
              "store",
              "tools",
              "text",
              "parallel_tool_calls",
              "tool_choice",
              "include",
              "context_management",
              "truncation",
              "max_output_tokens",
              "temperature",
              "top_p",
          ];
    fields(body, allowed);
    if (typeof body.model !== "string" || !body.model) {
        invalid("missing_required_parameter", "model");
    }
    if (compact && body.stream) {
        invalid("unsupported_parameter", "stream");
    }
    for (const k of ["stream", "store", "parallel_tool_calls", "background"]) {
        if (body[k] != null && typeof body[k] !== "boolean") {
            invalid("invalid_type", k);
        }
    }
    for (const k of ["prompt_cache_key", "instructions", "previous_response_id"]) {
        if (body[k] != null && typeof body[k] !== "string") {
            invalid("invalid_type", k);
        }
    }
    if (body.prompt_cache_key != null && (!body.prompt_cache_key.trim() || body.prompt_cache_key.length > 512)) {
        invalid("invalid_value", "prompt_cache_key");
    }
    if (
        body.max_output_tokens != null &&
        (!Number.isSafeInteger(body.max_output_tokens) || body.max_output_tokens <= 0)
    ) {
        invalid("invalid_value", "max_output_tokens");
    }
    if (body.reasoning != null) {
        fields(body.reasoning, ["effort", "summary", "context", "generate_summary"], "reasoning.");
        if (body.reasoning.effort != null && (typeof body.reasoning.effort !== "string" || !body.reasoning.effort)) {
            invalid("invalid_value", "reasoning.effort");
        }
    }
    if (body.include != null && (!Array.isArray(body.include) || body.include.some((v) => typeof v !== "string"))) {
        invalid("invalid_type", "include");
    }
    if (body.truncation != null && !["auto", "disabled"].includes(body.truncation)) {
        invalid("invalid_value", "truncation");
    }
    if (body.service_tier != null && typeof body.service_tier !== "string") {
        invalid("invalid_type", "service_tier");
    }
    if (body.text != null) {
        fields(body.text, ["format", "verbosity"], "text.");
        const f = body.text.format;
        if (f != null) {
            if (!["text", "json_schema", "json_object"].includes(f.type)) {
                invalid("invalid_format", "text.format");
            }
            if (
                f.type === "json_schema" &&
                (typeof f.name !== "string" ||
                    !f.name ||
                    !f.schema ||
                    typeof f.schema !== "object" ||
                    Array.isArray(f.schema) ||
                    (f.strict != null && typeof f.strict !== "boolean"))
            ) {
                invalid("invalid_schema", "text.format");
            }
        }
        if (body.text.verbosity != null && !["low", "medium", "high"].includes(body.text.verbosity)) {
            invalid("invalid_value", "text.verbosity");
        }
    }
    for (const k of ["conversation", "background"]) {
        if (body[k] != null && !(k === "background" && body[k] === false)) {
            invalid("unsupported_parameter", k);
        }
    }
    const omitted = optional.filter((k) => body[k] != null);
    if (strict && omitted.length) {
        invalid("unsupported_parameter", omitted[0]);
    }
    return omitted;
}
const calls = new Map([
    ["function_call", "function_call_output"],
    ["custom_tool_call", "custom_tool_call_output"],
    ["tool_search_call", "tool_search_output"],
]);
const results = new Set(calls.values());
function validContent(c: Part, spec: Model) {
    if (["input_text", "output_text"].includes(c?.type)) {
        return typeof c.text === "string";
    }
    if (c?.type === "input_image") {
        return (
            spec.input?.includes("image") &&
            typeof c.image_url === "string" &&
            /^data:image\/(png|jpeg|webp|gif);base64,[a-z\d+/]+=*$/i.test(c.image_url)
        );
    }
    return false;
}
const hostedTools = new Set(["image_generation", "web_search", "web_search_preview"]);
function checkTools(tools: unknown, depth = 0) {
    if (!Array.isArray(tools) || depth > 3) {
        invalid("invalid_tools");
    }
    for (const t of tools) {
        if (depth && hostedTools.has(t?.type)) {
            invalid("unsupported_tool");
        }
        if (t?.type === "namespace") {
            if (!t.name) {
                invalid("missing_namespace");
            }
            checkTools(t.tools, depth + 1);
        } else if (["function", "custom"].includes(t?.type)) {
            if (typeof t.name !== "string" || !t.name) {
                invalid("invalid_tool_name", "tools");
            }
            if (t.parameters != null && (typeof t.parameters !== "object" || Array.isArray(t.parameters))) {
                invalid("invalid_tool_parameters", "tools");
            }
            if (t.strict != null && typeof t.strict !== "boolean") {
                invalid("invalid_type", "tools");
            }
        } else if (
            !["web_search", "web_search_preview", "tool_search", "image_generation", "local_shell"].includes(t?.type)
        ) {
            invalid("unsupported_tool");
        }
    }
}
export function normalize(body: Body, catalog: ReadonlyMap<string, Model>, id?: string) {
    const spec = catalog.get(body.model);
    if (!spec) {
        invalid("unknown_model", "model");
    }
    if (body.previous_response_id || body.conversation || body.background) {
        invalid("requires_full_http_history");
    }
    if (body.stream != null && typeof body.stream !== "boolean") {
        invalid("invalid_type", "stream");
    }
    const input: readonly InputItem[] | undefined =
        typeof body.input === "string" ? [{ role: "user", content: body.input }] : body.input;
    if (!Array.isArray(input) || !input.length) {
        invalid("empty_input", "input");
    }
    const tools = body.tools ?? [];
    checkTools(tools);
    const native = input.some((i: InputItem) => i?.type === "additional_tools");
    const pending = new Map<string, string>(),
        seen = new Set<string>();
    const messages = input.map((i: InputItem) => {
        if (!i || typeof i !== "object") {
            invalid();
        }
        if (i.type === "additional_tools") {
            checkTools(i.tools);
            if (i.tools?.some((tool) => hostedTools.has(tool.type))) {
                invalid("unsupported_tool_scope", "input");
            }
            return i;
        }
        if (i.type === "compaction") {
            pending.clear();
            seen.clear();
            return i;
        }
        if (i.type && (calls.has(i.type) || results.has(i.type))) {
            if (i.type.startsWith("tool_search") && !i.call_id && i.execution === "server") {
                return i;
            }
            // The desktop host delivers its own thread input as a named notification,
            // not as the result of a model-issued function_call. Preserve the native
            // wire item. This does not resolve any pending model tool call.
            if (
                native &&
                i.type === "function_call_output" &&
                i.call_id == null &&
                i.namespace === "codex_app" &&
                ["create_thread", "send_message_to_thread"].includes(i.name ?? "") &&
                typeof i.output === "string"
            ) {
                return i;
            }
            if (typeof i.call_id !== "string" || !i.call_id) {
                invalid("missing_call_id");
            }
            const resultType = calls.get(i.type);
            if (resultType !== undefined) {
                if (
                    i.type === "function_call" &&
                    (typeof i.name !== "string" || !i.name || typeof i.arguments !== "string")
                ) {
                    invalid("invalid_tool_call", "input");
                }
                if (seen.has(i.call_id)) {
                    invalid("duplicate_call_id");
                }
                pending.set(i.call_id, resultType);
                seen.add(i.call_id);
            } else {
                if (pending.get(i.call_id) !== i.type) {
                    invalid("unmatched_tool_result");
                }
                if (
                    i.type !== "tool_search_output" &&
                    typeof i.output !== "string" &&
                    !(Array.isArray(i.output) && i.output.every((c) => validContent(c, spec)))
                ) {
                    invalid("invalid_tool_output");
                }
                pending.delete(i.call_id);
            }
            return i;
        }
        if (
            [
                "reasoning",
                "compaction_trigger",
                "web_search_call",
                "image_generation_call",
                "local_shell_call",
                "context_compaction",
            ].includes(i.type ?? "")
        ) {
            return i;
        }
        if (i.type && i.type !== "message") {
            invalid("unsupported_input_type");
        }
        if (!["system", "developer", "user", "assistant"].includes(i.role ?? "")) {
            invalid("invalid_message_role");
        }
        const content =
            typeof i.content === "string"
                ? [{ type: i.role === "assistant" ? "output_text" : "input_text", text: i.content }]
                : i.content;
        if (!Array.isArray(content) || !content.every((c) => validContent(c, spec))) {
            invalid("unsupported_content");
        }
        return { ...i, type: "message", role: i.role === "system" ? "developer" : i.role, content };
    });
    if (pending.size) {
        invalid("missing_tool_result");
    }
    const effort = body.reasoning?.effort ?? spec.effort;
    const allowed = spec.levels ?? Object.keys(spec.reasoningEfforts || {});
    if (effort && allowed.length && !allowed.includes(effort)) {
        invalid("unsupported_reasoning_effort", "reasoning.effort");
    }
    if (spec.reasoningEfforts === false && !allowed.length && body.reasoning?.effort) {
        invalid("unsupported_parameter", "reasoning.effort");
    }
    const choice = body.tool_choice;
    if (choice != null) {
        if (typeof choice === "string" ? !["auto", "none", "required"].includes(choice) : !choice.type) {
            invalid("invalid_tool_choice", "tool_choice");
        }
        if (
            typeof choice !== "string" &&
            choice.type === "function" &&
            !tools.some((t) => t.type === "function" && t.name === choice.name) &&
            !native
        ) {
            invalid("invalid_tool_choice", "tool_choice");
        }
    }
    const req = requestFor("", spec.id, {
        id,
        effort,
        tools,
        instructions: body.instructions || "Follow the client instructions. Use available tools when needed.",
    });
    const b = req.body;
    // Hosted tools require full Responses even when the model advertises Lite.
    // A later tool block changes scope mid-history and cannot be promoted safely.
    const hosted = tools.some((tool) => hostedTools.has(tool.type));
    if (
        hosted &&
        native &&
        (messages[0]?.type !== "additional_tools" || messages.slice(1).some((item) => item.type === "additional_tools"))
    ) {
        invalid("unsupported_tool_scope", "input");
    }
    if (hosted || (!spec.lite && !native)) {
        b.input = native ? messages.slice(1) : messages;
        if (!b.input.length) {
            invalid("empty_input", "input");
        }
        b.tools = native ? [...(messages[0]?.tools ?? []), ...tools] : tools;
        b.instructions = body.instructions || "Follow the client instructions.";
    } else if (native) {
        b.input = messages;
        if (tools.length) {
            b.tools = tools;
        }
        if (body.instructions) {
            b.instructions = body.instructions;
        }
    } else {
        b.input = [...b.input.slice(0, 2), ...messages];
        req.syntheticPrefix = true;
        stabilizePrefix(req);
    }
    if (body.reasoning) {
        b.reasoning = { ...b.reasoning, ...body.reasoning, effort };
    }
    if (hosted || !spec.lite) {
        delete req.headers["x-openai-internal-codex-responses-lite"];
        delete b.reasoning?.context;
    }
    for (const k of [
        "text",
        "max_output_tokens",
        "parallel_tool_calls",
        "tool_choice",
        "include",
        "context_management",
        "service_tier",
        "truncation",
    ]) {
        if (body[k] != null) {
            b[k] = body[k];
        }
    }
    for (const k of ["temperature", "top_p"]) {
        if (spec.sampling?.[k] && body[k] != null) {
            b[k] = body[k];
        }
    }
    if (spec.reasoningEfforts === false && !allowed.length) {
        delete b.reasoning;
        delete b.include;
    }
    if (spec.verbosity === false) {
        if (body.text?.verbosity != null) {
            invalid("unsupported_parameter", "text.verbosity");
        }
        if (!body.text?.format) {
            delete b.text;
        }
    }
    return req;
}

// The SDK's typed stream accumulator rejects provider-only events such as
// response.metadata. Forward the public Responses vocabulary, including tools.
const streamTypes = new Set(["error", "keepalive", "response.cancelled"]);
for (const [group, verbs] of [
    ["", "created queued in_progress completed failed incomplete"],
    ["output_item content_part reasoning_summary_part", "added done"],
    ["output_text.annotation", "added"],
    [
        "output_text refusal reasoning_text reasoning_summary_text function_call_arguments custom_tool_call_input mcp_call_arguments shell_call_output_content audio audio.transcript code_interpreter_call_code",
        "delta done",
    ],
    ["shell_call_command", "added delta done"],
    ["web_search_call file_search_call", "in_progress searching completed"],
    ["mcp_call mcp_list_tools", "in_progress completed failed"],
    ["image_generation_call", "in_progress generating partial_image completed"],
    ["code_interpreter_call", "in_progress interpreting completed"],
    ["compaction", "compacting"],
] as const) {
    for (const g of group.split(" ")) {
        for (const v of verbs.split(" ")) {
            streamTypes.add(["response", g, v].filter(Boolean).join("."));
        }
    }
}
export function publicEvent(type: string) {
    return streamTypes.has(type);
}
