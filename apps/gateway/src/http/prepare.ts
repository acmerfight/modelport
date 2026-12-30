import type http from "node:http";
import type { Body, Draft, Model, Tool } from "../contracts/wire.ts";
import { invalid } from "../domain/api-errors.ts";
import type { readPolicy } from "../domain/key-policy.ts";
import { affinity, applyCachePartition } from "../service/affinity.ts";
import type { mediaStore } from "../service/media.ts";
import type { responseState } from "../service/response-state.ts";
import { applyPolicy, samplingPolicy } from "./capabilities.ts";
import { chatRequest, chatStream } from "./chat.ts";
import { messagesRequest, messagesStream } from "./messages.ts";
import { normalize, validate } from "./protocol.ts";
import type { Progress } from "./types.ts";

type Context = {
    readonly req: http.IncomingMessage;
    readonly res: http.ServerResponse;
    readonly media: ReturnType<typeof mediaStore>;
    readonly histories: ReturnType<typeof responseState>;
    readonly record: Draft<Progress>;
    readonly fieldContext: Draft<{ readonly legacy: boolean; readonly prefixed: boolean }>;
    readonly catalog: ReadonlyMap<string, Model>;
    readonly policy: ReturnType<typeof readPolicy> | undefined;
    readonly stateOwner: string;
    readonly token: string;
    readonly identity: number | string;
    readonly expectedAccount: string | undefined;
    readonly allowMedia: () => Promise<void>;
    readonly signal: AbortSignal;
    readonly protocol: {
        readonly chat: boolean;
        readonly messages: boolean;
        readonly imageAPI: boolean;
        readonly compact: boolean;
    };
};
export async function prepare(
    incoming: Record<string, unknown>,
    {
        req,
        res,
        media,
        histories,
        record,
        fieldContext,
        catalog,
        policy,
        stateOwner,
        token,
        identity,
        expectedAccount,
        allowMedia,
        signal,
        protocol,
    }: Context,
) {
    const { id, started } = record;
    const { chat, messages, imageAPI, compact } = protocol;
    const member = typeof identity === "number";
    if (imageAPI) {
        if (typeof incoming["prompt"] !== "string" || !incoming["prompt"].trim()) {
            invalid("invalid_value", "prompt");
        }
        for (const k of Object.keys(incoming)) {
            if (!["model", "prompt", "size", "quality", "n", "response_format", "output_format"].includes(k)) {
                invalid("unsupported_parameter", k);
            }
        }
        const format = incoming["response_format"];
        if ((incoming["n"] ?? 1) !== 1 || (format !== undefined && format !== "b64_json")) {
            invalid("unsupported_parameter");
        }
        const tool: Draft<Tool> = { type: "image_generation" };
        for (const k of ["size", "quality", "output_format"]) {
            if (incoming[k] != null) {
                tool[k] = incoming[k];
            }
        }
        incoming = {
            model: incoming["model"] ?? policy?.defaultModel ?? "gpt-6.3-astra",
            reasoning: { effort: policy?.effort ?? "low" },
            input: incoming["prompt"],
            tools: [tool],
            tool_choice: { type: "image_generation" },
        };
    }
    const model = incoming["model"] === undefined ? policy?.defaultModel : incoming["model"];
    if (typeof model !== "string" || !catalog.has(model)) {
        invalid("unknown_model", "model");
    }
    if (policy?.models && !policy.models.includes(model)) {
        invalid("model_not_allowed", "model", 403);
    }
    record.model = model;
    let body: Body = { ...incoming, model };
    await media.expand(
        body,
        chat ? "chat" : messages ? "messages" : "responses",
        stateOwner,
        signal,
        allowMedia,
        record,
    );
    signal.throwIfAborted();
    if (record.media) {
        res.setHeader("x-local-media-frames", String(record.media.frames));
        res.setHeader("x-local-media-segments", String(record.media.segments));
    }
    const base = { id: "chatcmpl-" + id, created: Math.floor(started / 1000), model: body.model };
    const convertMessages = messages && body.stream ? messagesStream(base) : null;
    const convertChat = chat && body.stream ? chatStream(base, body.stream_options?.include_usage) : null;
    fieldContext.legacy = body.max_tokens != null;
    if (chat) {
        body = chatRequest(body);
    }
    if (messages) {
        body = messagesRequest(body);
    }
    const sampling = samplingPolicy(body, req.headers, record.endpoint);
    const omitted = [
        ...applyPolicy(body, catalog.get(body.model), sampling),
        ...validate(body, req.headers["x-local-strict"] === "true", compact),
    ];
    if (omitted.length) {
        record.omitted = omitted;
        res.setHeader("x-local-omitted-params", omitted.join(","));
    }
    if (policy?.effort && body.reasoning?.effort == null) {
        body = { ...body, reasoning: { ...body.reasoning, effort: policy.effort } };
    }
    const previous = body.previous_response_id;
    const resumed = histories.resume(body, stateOwner);
    if (
        record.client === "local" &&
        Array.isArray(body.input) &&
        body.input.some((i) => i?.type === "additional_tools")
    ) {
        record.client = "codex";
    }
    const key = resumed ?? affinity(body, req.headers, record.client, member ? identity : null, token);
    const request = normalize(body, catalog, key.automatic ? undefined : key.id);
    fieldContext.prefixed = !!request.syntheticPrefix;
    applyCachePartition(request, key);
    res.setHeader("x-local-cache-source", resumed ? "previous_response_id" : key.source);
    record.autoCache = !!key.automatic;
    record.noSessionHint = !resumed && (!!key.automatic || key.source === "independent");
    if (expectedAccount) {
        request.expectedAccount = expectedAccount;
    }
    const effort = request.body.reasoning?.effort;
    if (
        effort &&
        (catalog.get(model)?.levels?.includes(effort) ||
            ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(effort))
    ) {
        record.effort = effort;
    }
    if (compact) {
        request.body.input = [...request.body.input, { type: "compaction_trigger" }];
    }
    record.model = request.body.model;
    record.affinity = resumed ? "previous_response_id" : key.source;
    record.session = key.id.slice(0, 8);
    return { protocol, body, request, key, previous, base, convertMessages, convertChat };
}
