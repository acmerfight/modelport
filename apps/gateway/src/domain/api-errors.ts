import type { ProviderEvent } from "../contracts/wire.ts";
import { isRecord } from "../contracts/wire.ts";
import { tierError } from "./service-tier.ts";
import { failure } from "./streaming.ts";

export function invalid(code?: string, param: string | null = null, status = 400): never {
    throw Object.assign(failure(code, status), { param });
}

export function fields(
    value: unknown,
    names: readonly string[],
    prefix = "",
): asserts value is Record<string, unknown> {
    if (!isRecord(value)) {
        invalid("invalid_type", prefix || null);
    }
    for (const k of Object.keys(value)) {
        if (!names.includes(k) && value[k] != null) {
            invalid("unsupported_parameter", prefix + (/^[a-zA-Z0-9_-]{1,64}$/.test(k) ? k : "?"));
        }
    }
}

const explanations = new Map(
    Object.entries({
        request_exceeds_balance:
            "Request budget exceeds your remaining monthly points. Reduce the input or output limit.",
        quota_reserved:
            "Other requests are using your available points. Wait for completion, then check GET /v1/usage.",
        token_budget_too_large: "Estimated token count exceeds the burst limit. Reduce the request size.",
        token_rate_limited: "Token rate limit reached. Honor Retry-After before retrying.",
        queue_timeout: "The request expired while waiting for a slot. No generation started.",
        duplicate_request:
            "This idempotency key is already registered for this monthly period. No new generation started.",
        duplicate_image_request: "This image request key has already been used. Do not resubmit.",
        media_too_long: "Use a clip of at most 120 seconds.",
        file_not_found: "Attachment expired or unavailable for this key. Upload the file again.",
        invalid_media: "Invalid or unsupported audio/video data.",
        insufficient_quota: "Monthly points exhausted. No overage charges. Check GET /v1/usage.",
        subscription_expired: "Your monthly plan has expired. Manual renewal is required.",
        access_unavailable: "Member access could not be verified. Try again later.",
        ledger_unavailable: "Monthly usage is temporarily unavailable.",
        model_not_in_plan: "This model is not covered by the monthly plan.",
        invalid_api_key: "A valid local Bearer token is required.",
        [tierError]: "Only Standard speed is available. Select Standard or remove the speed or service tier override.",
        unsupported_parameter: "This parameter is not supported. Remove it and try again.",
        invalid_json: "Expected a JSON object encoded as UTF-8.",
        previous_response_not_found: "No matching stored response. Send full history or start with store=true.",
        unknown_model: "Unknown model. See GET /v1/models for available IDs.",
        upstream_idle_timeout: "Timed out waiting for data from the model.",
        upstream_no_progress: "The model stopped producing output.",
        upstream_stream_closed: "The model stream ended before completion.",
        provider_circuit_open: "Model temporarily unavailable after repeated upstream failures. Honor Retry-After.",
        gateway_busy: "Gateway at capacity. Honor the Retry-After header.",
        invalid_tool_history: "Each tool result must match one pending tool call.",
        unsupported_encoding: "Use identity or zstd encoding.",
        request_too_large: "Request exceeds the route size limit.",
        upstream_authentication_failed: "The model provider could not authenticate the gateway.",
    }),
);
export function errorBody(status: number, code: string, id: string, param: string | null = null) {
    const type =
        { 401: "authentication_error", 402: "billing_error", 403: "permission_error", 429: "rate_limit_error" }[
            status
        ] ?? (status >= 500 ? "server_error" : "invalid_request_error");
    const message =
        (param ? param + " — " : "") + (explanations.get(code) ?? code.replaceAll("_", " ")) + " (request " + id + ")";
    return { error: { message, type, param, code } };
}

// Keep provider field locations only. Raw upstream messages can contain prompts.
const pathRoot = new Set([
    "input",
    "instructions",
    "model",
    "reasoning",
    "text",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "max_output_tokens",
    "service_tier",
    "prompt_cache_key",
    "temperature",
    "top_p",
    "include",
    "truncation",
    "context_management",
    "previous_response_id",
    "store",
    "stream",
]);
const pathParts = new Set([
    "content",
    "text",
    "name",
    "description",
    "role",
    "type",
    "id",
    "call_id",
    "arguments",
    "output",
    "effort",
    "summary",
    "verbosity",
    "format",
    "schema",
    "parameters",
    "strict",
    "image_url",
    "detail",
    "tools",
    "function",
]);
export function safeParameter(value: unknown) {
    if (
        typeof value !== "string" ||
        value.length > 128 ||
        !/^[a-z_]+(?:(?:\.[a-z_]+)|(?:\.\d{1,6})|(?:\[\d{1,6}\]))*$/.test(value)
    ) {
        return null;
    }
    const [root, ...parts] = value.match(/[a-z_]+/g) ?? [];
    if (!root || !pathRoot.has(root) || !parts.every((x) => pathParts.has(x))) {
        return null;
    }
    return value.replace(/\.(\d+)/g, "[$1]");
}
export function clientParameter(
    value: unknown,
    { chat = false, fromUpstream = false, prefixed = false, legacy = false } = {},
) {
    let p = fromUpstream ? safeParameter(value) : typeof value === "string" ? value : null;
    if (typeof p !== "string" || !p) {
        return null;
    }
    if (fromUpstream && prefixed) {
        if (/^input\[0\]\.tools/.test(p)) {
            p = p.slice(9);
        } else if (p.startsWith("input[1]")) {
            p = "instructions";
        } else if (p.startsWith("input[")) {
            p = p.replace(/^input\[(\d+)\]/, (_, n) => (Number(n) < 2 ? "input" : "input[" + (Number(n) - 2) + "]"));
        }
    }
    if (!chat) {
        return p;
    }
    if (p.startsWith("input[")) {
        return "messages";
    }
    if (p.startsWith("text.format")) {
        return "response_format";
    }
    if (fromUpstream && p.startsWith("tools[")) {
        p = p.replace(/^(tools\[\d+\])\.(name|description|parameters|strict)/, "$1.function.$2");
    }
    return (
        new Map([
            ["reasoning.effort", "reasoning_effort"],
            ["text.verbosity", "verbosity"],
            ["input", "messages"],
            ["max_output_tokens", legacy ? "max_tokens" : "max_completion_tokens"],
        ]).get(p) ?? p
    );
}
const providerStatuses = new Map([
    ["rate_limit_exceeded", 429],
    ["insufficient_quota", 429],
    ["invalid_request_error", 400],
    ["invalid_parameter", 400],
    ["unsupported_parameter", 400],
    ["context_length_exceeded", 400],
    ["invalid_value", 400],
    ["invalid_api_key", 401],
    ["model_not_found", 404],
    ["server_error", 502],
    ["overloaded", 503],
]);
// A syntactically valid provider code can still carry arbitrary text.
export function diagnosticCode(code: string) {
    return explanations.has(code) ||
        providerStatuses.has(code) ||
        [
            "client_cancelled",
            "account_changed",
            "invalid_upstream_event",
            "invalid_terminal_response",
            "missing_compaction",
            "missing_generated_image",
            "ECONNRESET",
            "ETIMEDOUT",
            "ENOTFOUND",
            "UND_ERR_SOCKET",
        ].includes(code) ||
        /^upstream_http_[45]\d{2}$/.test(code)
        ? code
        : "upstream_error";
}

export function providerFailure(raw: ProviderEvent) {
    const obj = raw?.response?.error ?? raw?.error ?? raw;
    const code = obj?.code ?? raw?.type ?? "upstream_error";
    const status = providerStatuses.get(code) ?? 502;
    return Object.assign(failure(code, status), { param: safeParameter(obj?.["param"]) });
}
