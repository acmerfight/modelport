import type { IncomingHttpHeaders } from "node:http";
import type { Body, Model } from "../contracts/wire.ts";
import { invalid } from "../domain/api-errors.ts";
import { standardTier } from "../domain/service-tier.ts";

// Catalog flags describe the model. The independently verified provider profile
// describes this route. Unknown fields never silently become pass-through.
export function capabilities(spec: Model) {
    const levels = spec.levels ?? Object.keys(spec.reasoningEfforts || {});
    return {
        id: spec.id,
        service_tiers: [standardTier],
        default_service_tier: standardTier,
        hosted_tools: spec.oauth ? ["web_search"] : ["web_search", "image_generation"],
        input: spec.input ?? ["text"],
        context_window: spec.contextWindow ?? null,
        reasoning_efforts: levels,
        default_effort: spec.effort ?? null,
        verbosity: spec.verbosity !== false,
        sampling: { temperature: false, top_p: false, ...spec.sampling },
        output_budget: spec.oauth ? [] : ["max_output_tokens", "max_completion_tokens", "max_tokens"],
        prompt_cache: { key: true, automatic_prefix: true, explicit_options: false, retention: false },
        choices: 1,
        background: false,
        continuation: "explicit_store",
        store_ttl_seconds: 900,
    };
}
// Client profiles may only relax known, harmless defaults. Never use a
// client-supplied brand for authentication, entitlement, or model selection.
export function samplingPolicy(body: Body, headers: IncomingHttpHeaders, endpoint: string) {
    if (headers["x-local-param-policy"] != null || headers["x-local-strict"] === "true") {
        return headers;
    }
    const agent = headers["user-agent"] ?? "";
    const legacy =
        endpoint === "/v1/messages" &&
        /^claude-cli\/1\./.test(agent) &&
        (body.temperature === 0 || body.temperature === 1) &&
        body.top_p == null;
    const copilot =
        endpoint === "/v1/chat/completions" &&
        /^GitHubCopilotChat\/\d+\./i.test(agent) &&
        (body.temperature == null || body.temperature === 0.1) &&
        (body.top_p == null || body.top_p === 1);
    return legacy || copilot ? { ...headers, "x-local-param-policy": "compatible" } : headers;
}
export function applyPolicy(body: Body, spec: Model | undefined, headers: IncomingHttpHeaders) {
    if (!spec) {
        return [];
    }
    const profile = capabilities(spec);
    const compatible = headers["x-local-param-policy"] === "compatible" && headers["x-local-strict"] !== "true";
    const omitted = [];
    if (spec.oauth) {
        const hosted = (tools: unknown) =>
            Array.isArray(tools) &&
            tools.some((t) =>
                [
                    "image_generation",
                    "tool_search",
                    "file_search",
                    "code_interpreter",
                    "computer",
                    "computer_use_preview",
                    "mcp",
                ].includes(t?.type),
            );
        if (
            hosted(body.tools) ||
            (Array.isArray(body.input) && body.input.some((i) => i?.type === "additional_tools" && hosted(i.tools)))
        ) {
            invalid("unsupported_parameter", "tools");
        }
        for (const key of ["max_output_tokens", "truncation"]) {
            if (body[key] != null) {
                if (headers["x-local-strict"] === "true") {
                    invalid("unsupported_parameter", key);
                }
                omitted.push(key);
            }
        }
    }
    for (const [k, max] of [
        ["temperature", 2],
        ["top_p", 1],
    ] as const) {
        if (body[k] == null) {
            continue;
        }
        if (!Number.isFinite(body[k]) || body[k] < 0 || body[k] > max) {
            invalid("invalid_value", k);
        }
        if (profile.sampling[k]) {
            continue;
        }
        if (!compatible) {
            invalid("unsupported_parameter", k);
        }
        delete body[k];
        omitted.push(k);
    }
    return omitted;
}
