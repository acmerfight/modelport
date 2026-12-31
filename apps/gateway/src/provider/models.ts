import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { GatewayError } from "../contracts/error.ts";
import { type CatalogEntry, isRecord, type Model, type Models } from "../contracts/wire.ts";
import { fetchModelCatalog } from "./direct.ts";

export const compatibleVersion = "0.180.0";
const dshLevels = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);

function isEntry(value: unknown): value is CatalogEntry {
    if (!isRecord(value) || typeof value["slug"] !== "string" || typeof value["visibility"] !== "string") {
        return false;
    }
    const levels = value["supported_reasoning_levels"];
    const input = value["input_modalities"];
    return (
        (levels == null ||
            (Array.isArray(levels) && levels.every((x) => isRecord(x) && typeof x["effort"] === "string"))) &&
        (input == null || (Array.isArray(input) && input.every((x) => typeof x === "string"))) &&
        ["default_reasoning_level", "display_name"].every((k) => value[k] == null || typeof value[k] === "string") &&
        ["use_responses_lite", "support_verbosity"].every((k) => value[k] == null || typeof value[k] === "boolean") &&
        (value["context_window"] == null || typeof value["context_window"] === "number")
    );
}
export function selectableModels(raw: unknown, oauth = false) {
    if (!isRecord(raw) || !Array.isArray(raw["models"])) {
        throw new GatewayError("invalid_catalog", "Invalid model catalog");
    }
    const entries = raw["models"].filter(isEntry);
    const result = new Map<string, Model>();
    for (const m of entries) {
        if (m.visibility !== "list" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(m.slug ?? "")) {
            continue;
        }
        const levels = (m.supported_reasoning_levels ?? []).map((x) => x.effort).filter((x) => dshLevels.has(x));
        result.set(m.slug, {
            id: m.slug,
            levels: (m.supported_reasoning_levels ?? []).map((x) => x.effort),
            input: (m.input_modalities ?? ["text"]).filter((x) => x === "text" || x === "image"),
            name: m.display_name || m.slug,
            contextWindow: m.context_window,
            reasoningEfforts: levels.length ? Object.fromEntries(levels.map((x) => [x, x])) : false,
            effort: m.default_reasoning_level,
            lite: oauth || m.use_responses_lite !== false,
            ...(oauth && { oauth }),
            verbosity: m.support_verbosity !== false,
        });
    }
    if (!result.size) {
        throw new GatewayError("empty_catalog", "No selectable Codex models");
    }
    const list: Models = [...result.values()];
    Object.defineProperty(list, "catalog", {
        // Both the served catalog and exported Codex profiles use this projection.
        value: entries
            .filter((m) => result.has(m.slug) && m.visibility === "list")
            .map((entry) => ({
                ...entry,
                additional_speed_tiers: [],
                service_tiers: [],
                default_service_tier: null,
            })),
    });
    return list;
}

export async function loadModels(signal?: AbortSignal) {
    let cache: unknown;
    try {
        const home = process.env["CODEX_HOME"] || join(homedir(), ".codex");
        cache = JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8"));
    } catch {}
    // An older CLI can replace the shared Desktop cache. Keep at least the tested Desktop version.
    const cachedVersion =
        isRecord(cache) && typeof cache["client_version"] === "string"
            ? cache["client_version"].match(/^\d+\.\d+\.\d+/)?.[0]
            : undefined;
    const version =
        cachedVersion && cachedVersion.localeCompare(compatibleVersion, "en", { numeric: true }) > 0
            ? cachedVersion
            : compatibleVersion;
    try {
        return selectableModels(await fetchModelCatalog(version, signal));
    } catch (error) {
        signal?.throwIfAborted();
        if (!cache) {
            throw error;
        }
        console.warn("Live catalog unavailable, using local Codex cache");
        return selectableModels(cache);
    }
}

export function dshPatch(models: Models, url: string, preferred?: string, effort?: string, maxTokens?: number) {
    const selected = models.find((m) => m.id === preferred) ?? models.find((m) => m.id === "gpt-6-astra") ?? models[0];
    if (!selected) {
        throw new GatewayError("empty_catalog", "No selectable Codex models");
    }
    const lines = models
        .map(
            ({ id, name, contextWindow, reasoningEfforts, input }) =>
                "          - " + JSON.stringify({ id, name, contextWindow, reasoningEfforts, input, maxTokens }),
        )
        .join("\n");
    return `- id: session-title-llm
  disabled: true
- id: system-prompt
  config:
    personaSuffix: >-
      For file tools, pass the literal path as the path argument. Keep instructions,
      comments and location descriptions outside that argument. For a named file
      in the working directory, pass its exact relative name. If a read fails,
      check the path against the requested name before trying again.
- id: llm-pi-ai
  config:
    providers:
      local-codex:
        displayName: ModelPort
        apiKeyEnv: DSH_GATEWAY_API_KEY
        api: openai-responses
        baseURL: ${url}
        headers:
          X-Local-Client: dsh
        streamIdleTimeoutMs: 300000
        retryPolicy:
          mode: normal
          maxRetries: 0
        models:
${lines}
- id: agent-default-model
  config:
    provider: local-codex
    model: ${selected.id}
${effort ? "    reasoningEffort: " + effort + "\n" : ""}`;
}
