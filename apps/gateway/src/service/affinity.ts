import { createHash, createHmac, randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { Body, Draft, InputItem, Upstream } from "../contracts/wire.ts";

function scopedId(...parts: unknown[]) {
    const bytes = createHash("sha256").update(JSON.stringify(parts)).digest();
    bytes[6] = (bytes.readUInt8(6) & 15) | 0x50;
    bytes[8] = (bytes.readUInt8(8) & 63) | 0x80;
    const h = bytes.toString("hex");
    return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join("-");
}

export function affinity(
    body: Body,
    headers: IncomingHttpHeaders,
    client = "local",
    member: number | null = null,
    secret: string,
) {
    // A declared thread always wins. An inferred prefix is a cache partition only.
    for (const [source, value] of [
        ["prompt_cache_key", body.prompt_cache_key],
        ["session-id", headers["session-id"]],
        ["x-session-id", headers["x-session-id"]],
        ["thread-id", headers["thread-id"]],
        ["x-thread-id", headers["x-thread-id"]],
        ["x-conversation-id", headers["x-conversation-id"]],
        ["x-claude-code-session-id", headers["x-claude-code-session-id"]],
    ] as const) {
        if (typeof value === "string" && value.trim() && value.length <= 512) {
            return {
                source,
                id: scopedId(
                    client === "codex" ? "local-codex-v1" : "local-dsh-v1",
                    body.model,
                    value,
                    ...(member === null ? [] : [member]),
                ),
            };
        }
    }
    if (secret && headers["x-local-auto-cache"] !== "off") {
        // Cline's AI SDK adapter already sends summaries without tools. Preserve
        // its existing partitions across upgrades instead of hashing more text.
        const separateSummary = /^ai-sdk-openai-compatible\//i.test(headers["user-agent"] ?? "");
        const anchor = prefixAnchor(body, separateSummary);
        if (anchor) {
            // Never write raw client identity, agent names or prompt material to logs.
            const mac = createHmac("sha256", secret);
            const scope = [
                member,
                client,
                body.model,
                headers["user-agent"]?.split(/[ /]/)[0]?.slice(0, 80),
                body.safety_identifier ?? null,
                body.user ?? body.metadata?.user_id ?? null,
                anchor,
            ];
            const id = scopedId("cache-v2", mac.update(JSON.stringify(scope)).digest("hex"));
            return { source: "auto_" + anchor[0], id, automatic: true };
        }
    }
    return { source: "independent", id: randomUUID() };
}

export function stabilizePrefix(request: Draft<Upstream>) {
    const thread = request.body.prompt_cache_key;
    request.body.input = request.body.input.map((item, index) => {
        if (index > 1) {
            return item;
        }
        // Hosted tools require typed IDs. Leave synthetic IDs to the provider.
        if (request.body.tools?.length) {
            const { id: _id, ...rest } = item;
            return rest;
        }
        return { ...item, id: scopedId(thread, index, item.type, item.tools ?? item.content) };
    });
    const meta = JSON.parse(request.headers["x-codex-turn-metadata"]);
    meta.context_window_id = scopedId(thread, "window");
    const value = JSON.stringify(meta);
    request.headers["x-codex-turn-metadata"] = value;
    request.body.client_metadata["x-codex-turn-metadata"] = value;
}

// Never sort tool definitions or change application prompts. Match a bounded,
// stable beginning of the request so appending history doesn't change routing.
function prefixAnchor(body: Body, separateSummary: boolean) {
    const items: InputItem[] = Array.isArray(body.input) ? body.input : [{ role: "user", content: body.input }];
    const tools = body.tools?.length ? body.tools : items.find((i) => i?.type === "additional_tools")?.tools;
    // Tool-using agents may have a long common boilerplate before switching
    // between task and summary instructions. Keep those cache lanes separate.
    const limit = tools?.length && !separateSummary ? 4096 : 1024;
    const parts = [];
    if (typeof body.instructions === "string" && body.instructions.trim()) {
        parts.push(body.instructions.slice(0, limit));
    }
    let user = "";
    for (const item of items) {
        if (!item || item.type === "additional_tools") {
            continue;
        }
        const text =
            typeof item.content === "string"
                ? item.content
                : Array.isArray(item.content)
                  ? item.content.find((p) => typeof p?.text === "string")?.text
                  : null;
        if (item.role === "user") {
            user = text ?? "";
            break;
        }
        if (!["developer", "system"].includes(item.role ?? "")) {
            break;
        }
        if (text) {
            parts.push(text.slice(0, limit));
        }
        if (parts.length >= 2) {
            break;
        }
    }
    const prefix = parts.join("\n").slice(0, limit);
    const toolHash =
        Array.isArray(tools) && tools.length ? createHash("sha256").update(JSON.stringify(tools)).digest("hex") : null;
    if (toolHash) {
        return ["tools", toolHash, prefix];
    }
    if (prefix) {
        return ["instructions", prefix];
    }
    if (user.length >= 512) {
        return ["document", user.slice(0, 512)];
    }
    if (user && items.length > 1 && items.some((i) => i?.role === "assistant")) {
        return ["history", user];
    }
    return null;
}

// Keep real threads and all turn/request IDs independent. The provider uses
// session-id for cache routing; no prior messages are inferred from this key.
export function applyCachePartition(
    request: Draft<Upstream>,
    key: { readonly id: string; readonly automatic?: boolean },
) {
    if (!key.automatic) {
        return;
    }
    const { headers, body } = request;
    body.prompt_cache_key = key.id;
    headers["session-id"] = key.id;
    const meta = JSON.parse(headers["x-codex-turn-metadata"]);
    meta.session_id = key.id;
    body.client_metadata.session_id = key.id;
    headers["x-codex-turn-metadata"] = body.client_metadata["x-codex-turn-metadata"] = JSON.stringify(meta);
    if (request.syntheticPrefix) {
        stabilizePrefix(request);
    }
}
