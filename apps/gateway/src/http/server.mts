import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { zstdDecompressSync } from "node:zlib";
import { managementPath } from "@modelport/contracts";
import { affinity, applyCachePartition } from "../affinity.mts";
import { clientParameter, diagnosticCode, errorBody, invalid, providerFailure } from "../api-errors.mts";
import { applyPolicy, capabilities, samplingPolicy } from "../capabilities.mts";
import { chatRequest, chatResponse, chatStream } from "../chat.mts";
import { portOf } from "../contracts/network.mts";
import type { Body, Draft, Model, Models, ProviderEvent, Send, Tool } from "../contracts/wire.mts";
import { isRecord } from "../contracts/wire.mts";
import { classifyResult } from "../domain/outcome.mts";
import type { Usage } from "../domain/pricing.mts";
import { budgetFor, estimateInput, meteredModel } from "../domain/pricing.mts";
import { fairScheduler } from "../fair-scheduler.mts";
import { providerHealth } from "../health.mts";
import { generated, meterTools } from "../image-usage.mts";
import { attachSocket } from "../inbound.mts";
import { mediaStore, uploadLimit } from "../media.mts";
import { messagesError, messagesRequest, messagesResponse, messagesStream } from "../messages.mts";
import type { createMonitor } from "../monitor.mts";
import { normalize, publicEvent, validate } from "../protocol.mts";
import { responseState } from "../response-state.mts";
import { streamWindows } from "../resume.mts";
import type { openMonthly } from "../service/monthly.mts";
import { tokenRate } from "../service/token-rate.mts";
import { failure, idleClock, readUsage } from "../streaming.mts";

type Progress = {
    readonly id: string;
    readonly endpoint: string;
    readonly member: number | undefined;
    readonly started: number;
    stage: "parse" | "queue" | "prepare" | "upstream" | "stream";
    upstreamMs?: number;
    httpStatus?: number;
    client: string;
    readonly agent: string;
    readonly transport: string;
    model: string | null;
    firstMs: number | null;
    events: number;
    usage: Usage | null;
    heavy?: boolean;
    queueMs?: number;
    media?: { files: number; frames: number; segments: number };
    omitted?: string[];
    autoCache?: boolean;
    noSessionHint?: boolean;
    effort?: string | undefined;
    affinity?: string;
    session?: string;
    reservedPoints?: number;
    lastByteAt?: number;
    lastProgressAt?: number;
    firstProgressMs?: number;
    firstTextMs?: number;
    maxProgressGapMs?: number;
    lastAt?: number;
    incompleteReason?: string;
    storeWarning?: string;
    error?: string;
    points?: number | undefined;
    billingPending?: boolean;
    resumes?: number;
};
export type Report = Readonly<
    Progress & {
        outcome: string;
        calls: number;
        toolResults: number;
        usageState: string;
        ms: number;
        quotaBlocked?: boolean;
    }
>;
export type GatewayOptions = {
    readonly token: string;
    readonly managementKey?: string | undefined;
    readonly models?: Models;
    readonly port?: number;
    readonly send?: Send;
    readonly report?: (record: Report) => void;
    readonly idleMs?: number;
    readonly progressMs?: number;
    readonly sockets?: boolean;
    readonly scheduling?: (Parameters<typeof fairScheduler>[0] & Parameters<typeof tokenRate>[0]) | undefined;
    readonly expectedAccount?: string | undefined;
    readonly monitor?: Pick<ReturnType<typeof createMonitor>, "attach" | "inFlight"> & {
        readonly report: (r: Report) => void;
        readonly serve?: ReturnType<typeof createMonitor>["serve"];
        readonly rejected?: ReturnType<typeof createMonitor>["rejected"];
        readonly settlement?: ReturnType<typeof createMonitor>["settlement"];
    };
    readonly monthly?: Awaited<ReturnType<typeof openMonthly>> | null | undefined;
};
function isFailure(
    value: unknown,
): value is Error & { code?: string; status?: number; until?: number; inferenceNotSent?: boolean } {
    return (
        value instanceof Error &&
        (!("code" in value) || typeof value.code === "string") &&
        (!("status" in value) || typeof value.status === "number") &&
        (!("until" in value) || value.until === undefined || typeof value.until === "number") &&
        (!("inferenceNotSent" in value) || typeof value.inferenceNotSent === "boolean")
    );
}

// Loopback Responses and Chat gateway. Never accept an upstream URL or credential.

function reply(res: http.ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
}

export async function serveGateway({
    token,
    models,
    port = 0,
    send,
    report = () => {},
    idleMs = 120_000,
    progressMs = 270_000,
    sockets = false,
    scheduling,
    checkpoint,
    expectedAccount,
    authMode = "codex",
    monitor,
    monthly,
    checkAccess,
    managementKey,
}: GatewayOptions & {
    checkAccess: ((id: number, digest: string, signal: AbortSignal) => Promise<boolean>) | undefined;
    models: Models;
    send: Send;
    checkpoint?: {
        readonly save: (value: unknown) => void;
        readonly take: () =>
            | {
                  histories: Parameters<ReturnType<typeof responseState>["restore"]>[0];
                  files: Parameters<ReturnType<typeof mediaStore>["restore"]>[0];
              }
            | undefined;
    } | null;
    authMode?: string;
}) {
    if (!token || token.length < 32) {
        throw Error("Expected a strong gateway token");
    }
    const catalog = new Map(models.map((m) => [m.id, m]));
    const secret = Buffer.from("Bearer " + token);
    const identify = (header?: string) => {
        header = header?.replace(/^Bearer +/i, "Bearer ");
        const auth = Buffer.from(header ?? "");
        if (auth.length === secret.length && timingSafeEqual(auth, secret)) {
            return { identity: "owner" as const, policy: undefined };
        }
        return monthly?.resolveKey(header) ?? null;
    };
    // A lost disable request leaves the local ledger valid until the next retry.
    const checkMember = async (
        header: string | undefined,
        identity: number | string,
        signal: AbortSignal,
    ): Promise<401 | 503 | undefined> => {
        if (typeof identity !== "number" || !monthly) {
            return;
        }
        try {
            const digest = monthly.webBinding(identity);
            if (!digest) {
                return;
            }
            if (!checkAccess) {
                return 503;
            }
            if (!(await checkAccess(identity, digest, signal)) || identify(header)?.identity !== identity) {
                return 401;
            }
            return undefined;
        } catch {
            return 503;
        }
    };
    const media = mediaStore();
    const histories = responseState();
    const streams = streamWindows();
    const exhausted = new Map<number, number>();
    function markExhausted(res: http.ServerResponse, until: number | undefined) {
        if (until !== undefined && Number.isFinite(until)) {
            res.setHeader("x-local-quota-backoff-ms", String(Math.max(0, Math.min(until - Date.now(), 30000))));
        }
        res.setHeader("x-should-retry", "false");
        res.setHeader("x-local-quota-remaining", "0");
    }
    function rememberExhausted(identity: number, res: http.ServerResponse, until: number | undefined) {
        markExhausted(res, until);
        if (until === undefined || !Number.isFinite(until)) {
            return;
        }
        if (exhausted.size >= 1024) {
            const oldest = exhausted.keys().next();
            if (!oldest.done) {
                exhausted.delete(oldest.value);
            }
        }
        exhausted.set(identity, Math.min(until, Date.now() + 30000));
    }
    const modelInfo = (m: Model) => ({ id: m.id, object: "model", created: m.created ?? 0, owned_by: "local" });
    const schedulingQueue = fairScheduler(scheduling, monthly?.concurrency);
    const rate = scheduling?.tpm === 0 ? null : tokenRate(scheduling);
    let inspecting = 0;
    const health = providerHealth();
    const scope = (identity: number | string, model: string) => (identity === "owner" ? model : identity + "/" + model);
    const inFlight = monitor?.inFlight ?? new Map<string, Progress>();
    let active = 0,
        authRetryAt = 0;
    const server = http.createServer(async (req, res) => {
        if (
            monitor?.serve &&
            req.method === "GET" &&
            ["/monitor", "/monitor/data"].includes(req.url ?? "") &&
            req.headers.host === "127.0.0.1:" + portOf(server) &&
            (!req.headers.origin || req.headers.origin === "http://" + req.headers.host)
        ) {
            return monitor.serve(req, res, schedulingQueue.status());
        }
        const id = randomBytes(12).toString("hex");
        res.setHeader("x-local-request-id", id);
        res.setHeader("x-request-id", id);
        const route = (req.url?.split("?")[0] ?? "").replace(/\/$/, "");
        const messages = route === "/v1/messages";
        if (messages) {
            res.setHeader("request-id", id);
        }
        const fault = (status: number, code: string, param?: string | null) => {
            const result = errorBody(status, code, id, param);
            return messages ? messagesError(status, result, id) : result;
        };
        const reject = (status: number, code: string, param?: string | null) => {
            // The edge health check deliberately requests the catalog without credentials.
            if (!(req.method === "GET" && route === "/v1/models" && !req.headers.authorization && status === 401)) {
                monitor?.rejected?.(id, "access", status, code, principal?.identity, route);
            }
            reply(res, status, fault(status, code, param));
        };
        let principal: ReturnType<typeof identify> | undefined;
        const local = !req.headers.origin && req.headers.host === "127.0.0.1:" + portOf(server);
        if (route === managementPath) {
            if (
                !monthly ||
                !managementKey ||
                !/^mp-admin-[a-f0-9]{64}$/.test(managementKey) ||
                managementKey === token
            ) {
                return reject(404, "unknown_endpoint");
            }
            const credential = Buffer.from(req.headers.authorization ?? "");
            const expected = Buffer.from("Bearer " + managementKey);
            if (!local || credential.length !== expected.length || !timingSafeEqual(credential, expected)) {
                return reject(401, "invalid_api_key");
            }
            if (req.method !== "POST" || req.headers["content-type"]?.split(";")[0] !== "application/json") {
                return reject(400, "invalid_request");
            }
            try {
                const chunks: Buffer[] = [];
                let bytes = 0;
                for await (const part of req) {
                    bytes += part.length;
                    if (bytes > 2048) {
                        return reject(413, "request_too_large");
                    }
                    chunks.push(part);
                }
                const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                return reply(res, 200, monthly.manage(data));
            } catch (e) {
                const code = isFailure(e) ? e.code : undefined;
                if (code === "member_exists" || code === "unknown_member") {
                    return reject(409, "member_conflict");
                }
                if (e instanceof SyntaxError || code === "invalid_limits" || code === "invalid_email") {
                    return reject(400, "invalid_request");
                }
                return reject(503, "ledger_unavailable");
            }
        }
        const header =
            req.headers.authorization ??
            (messages && req.headers["x-api-key"] ? "Bearer " + req.headers["x-api-key"] : undefined);
        try {
            if (local) {
                principal = identify(header);
            }
        } catch {
            return reject(503, "ledger_unavailable");
        }
        if (!principal) {
            res.setHeader("www-authenticate", "Bearer");
            return reject(401, "invalid_api_key");
        }
        const { identity, policy } = principal;
        const member = typeof identity === "number" && monthly != null;
        const abort = new AbortController();
        let window: ReturnType<typeof streams.open> | undefined;
        res.once("close", () => {
            if (!window) {
                abort.abort();
            }
        });
        if (member) {
            const denied = await checkMember(header, identity, abort.signal);
            if (denied) {
                return reject(denied, denied === 401 ? "invalid_api_key" : "access_unavailable");
            }
        }
        // Bind saved material to the original credential, even if a database is replaced.
        const stateOwner = createHmac("sha256", token)
            .update(
                JSON.stringify([
                    identity,
                    req.headers.authorization?.replace(/^Bearer +/i, "") ?? req.headers["x-api-key"],
                ]),
            )
            .digest("hex");
        const streamRoute = /^\/v1\/streams\/([a-f0-9]{40})$/.exec(route);
        if (streamRoute) {
            return streams.handle(req, res, streamRoute[1] ?? "", stateOwner, reject);
        }
        const upload = route === "/v1/files" || route === "/v1/audio/transcriptions";
        const imageAPI = route === "/v1/images/generations";
        const file = /^\/v1\/files\/(file-[0-9a-f]{40})$/.exec(route);
        if (file && req.method === "DELETE") {
            if (!media.remove(stateOwner, file[1] ?? "")) {
                return reject(404, "file_not_found");
            }
            return reply(res, 200, { id: file[1] ?? "", object: "file", deleted: true });
        }
        const chat = route === "/v1/chat/completions",
            compact = route === "/v1/responses/compact";
        const detail = /^\/v1\/models\/([^/]+)$/.exec(route);
        const method =
            detail ||
            route === "/v1/models" ||
            route === "/v1/status" ||
            route === "/v1/usage" ||
            route === "/v1/capabilities"
                ? "GET"
                : upload || imageAPI || chat || messages || compact || route === "/v1/responses"
                  ? "POST"
                  : null;
        if (!method) {
            return reject(404, "unknown_endpoint");
        }
        if (req.method !== method) {
            res.setHeader("allow", method);
            return reject(405, "method_not_allowed");
        }
        const visible = (id: string) =>
            !member || (meteredModel(id) && (!policy?.models || policy.models.includes(id)));
        if (route === "/v1/capabilities") {
            return reply(res, 200, {
                object: "list",
                data: models
                    .filter((m) => visible(m.id))
                    .map((m) => capabilities(policy?.effort ? { ...m, effort: policy.effort } : m)),
            });
        }
        if (route === "/v1/usage") {
            if (!member) {
                return reply(res, 200, { plan: "local_owner" });
            }
            try {
                return reply(res, 200, monthly.info(identity, scheduling?.perUser));
            } catch {
                return reject(503, "ledger_unavailable");
            }
        }
        if (detail) {
            if (!visible(detail[1] ?? "")) {
                return reject(404, "unknown_model", "model");
            }
            const spec = catalog.get(detail[1] ?? "");
            return spec ? reply(res, 200, modelInfo(spec)) : reject(404, "unknown_model", "model");
        }
        if (member && route === "/v1/status") {
            return reject(403, "owner_only");
        }
        if (req.method === "GET" && route === "/v1/status") {
            let pendingReview: number | undefined;
            try {
                pendingReview = monthly?.reviewCount();
            } catch {
                return reject(503, "ledger_unavailable");
            }
            return reply(res, 200, {
                service: "local-responses-v2",
                auth_mode: authMode,
                pid: process.pid,
                health: Object.fromEntries(models.map((m) => [m.id, health.status(m.id)])),
                active,
                scheduling: schedulingQueue.status(),
                pending_review: pendingReview,
                tokenRate: rate?.status(),
                unpriced_models: models.filter((m) => !meteredModel(m.id)).map((m) => m.id),
                login_retry_ms: Math.max(0, authRetryAt - Date.now()),
                models: models.map((m) => m.id),
            });
        }
        if (req.method === "GET" && route === "/v1/models") {
            const available = models.filter((m) => visible(m.id));
            const entries = models.catalog
                ?.filter((m) => visible(m.slug))
                .map((m) => (policy?.effort ? { ...m, default_reasoning_level: policy.effort } : m));
            return reply(res, 200, {
                object: "list",
                models:
                    entries ??
                    available.map((m) => ({
                        slug: m.id,
                        ...(policy?.effort && { default_reasoning_level: policy.effort }),
                        display_name: m.name || m.id,
                        visibility: "list",
                        context_window: m.contextWindow,
                    })),
                data: available.map(modelInfo),
            });
        }
        const finish = (data?: string) => (window ? window.end(data) : res.end(data));
        const started = Date.now();
        const record: Progress = {
            id,
            endpoint: route,
            stage: "parse",
            member: member ? identity : undefined,
            started,
            client:
                req.headers["x-local-client"] === "dsh" || req.headers["x-local-client"] === "codex"
                    ? req.headers["x-local-client"]
                    : "local",
            // Display a stable pseudonym instead of an untrusted User-Agent string.
            agent: createHmac("sha256", token)
                .update(JSON.stringify([identity, req.headers["user-agent"]?.split(/[ /]/)[0]?.slice(0, 80)]))
                .digest("hex")
                .slice(0, 10),
            transport: req.headers["x-local-transport"] === "ws" ? "ws" : "http",
            model: null,
            firstMs: null,
            events: 0,
            usage: null,
        };
        // Re-authenticate every request. During a burst of SDK retries, skip
        // decompression, validation and SQLite debit attempts. Never cache 429.
        if (member && exhausted.has(identity)) {
            let until = exhausted.get(identity);
            // An operator can increase the current allowance while the retry backoff is active.
            try {
                if (!monthly.exhausted(identity)) {
                    until = undefined;
                }
            } catch {
                return reject(503, "ledger_unavailable");
            }
            if (until !== undefined && until > Date.now()) {
                markExhausted(res, until);
                res.setHeader("x-local-quota-blocked", "1");
                const row = {
                    ...record,
                    outcome: "402",
                    error: "insufficient_quota",
                    quotaBlocked: true,
                    httpStatus: 402,
                    usageState: "not_sent",
                    ms: 0,
                    calls: 0,
                    toolResults: 0,
                };
                monitor?.report(row);
                report(row);
                req.resume();
                return reply(res, 402, fault(402, "insufficient_quota"));
            }
            exhausted.delete(identity);
        }
        let release: Awaited<ReturnType<typeof schedulingQueue.acquire>> | undefined,
            refresh: NodeJS.Timeout | undefined,
            providerOutcome: Parameters<typeof classifyResult>[0]["provider"],
            settleRate: ((actual?: number) => void) | undefined,
            upstreamStart: number | undefined,
            queued: number | undefined;
        // Waiting sockets remain paused. Abort the wait if the caller leaves.
        req.once("aborted", () => abort.abort());
        let clock: ReturnType<typeof idleClock> | undefined,
            finishHealth: ReturnType<typeof health.start> | undefined,
            progress: ReturnType<typeof idleClock> | undefined,
            ledgerOpen = false;
        const fieldContext = { chat, legacy: false, prefixed: false };
        let sequence = 0;
        let signal = abort.signal;
        let outcome = "failed",
            toolResults = 0,
            calls = 0;
        try {
            const limit = upload ? uploadLimit : 8 * 1024 * 1024;
            const bytes = Number(req.headers["content-length"]);
            if (bytes > limit) {
                invalid("request_too_large", null, 413);
            }
            async function read() {
                const chunks = [];
                let size = 0;
                for await (const chunk of req) {
                    size += chunk.length;
                    if (size > limit) {
                        throw Object.assign(Error(), { status: 413 });
                    }
                    chunks.push(chunk);
                }
                return Buffer.concat(chunks);
            }
            async function parse() {
                let body: unknown;
                const encoding = req.headers["content-encoding"] ?? "identity";
                if (!["identity", "zstd"].includes(encoding)) {
                    throw failure("unsupported_encoding", 415);
                }
                const raw = await read();
                try {
                    const content =
                        encoding === "zstd" ? zstdDecompressSync(raw, { maxOutputLength: 8 * 1024 * 1024 }) : raw;
                    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(content));
                } catch (e) {
                    if (e instanceof Error && "code" in e && e.code === "ERR_BUFFER_TOO_LARGE") {
                        invalid("request_too_large", null, 413);
                    }
                    invalid("invalid_json");
                }
                if (!isRecord(body)) {
                    invalid("invalid_json");
                }
                return body;
            }
            // Inspect only small, size-declared JSON. Keep large/unknown request streams paused.
            let incoming: Record<string, unknown> | undefined;
            if (
                !upload &&
                bytes <= 65536 &&
                (req.headers["content-encoding"] ?? "identity") === "identity" &&
                inspecting < 48
            ) {
                inspecting++;
                try {
                    incoming = await parse();
                } finally {
                    inspecting--;
                }
            }
            record.heavy =
                upload ||
                imageAPI ||
                compact ||
                bytes > 65536 ||
                Number(
                    incoming?.["max_output_tokens"] ??
                        incoming?.["max_completion_tokens"] ??
                        incoming?.["max_tokens"] ??
                        0,
                ) > 1024;
            record.stage = "queue";
            queued = Date.now();
            inFlight.set(record.id, record);
            release = await schedulingQueue.acquire(identity, signal, record.heavy);
            record.queueMs = Date.now() - queued;
            res.setHeader("x-local-queue-ms", String(record.queueMs));
            active++;
            record.stage = "prepare";
            signal.throwIfAborted();
            const checkSubscription = () => {
                if (member) {
                    try {
                        monthly.checkActive(identity);
                        if (identify(header)?.identity !== identity) {
                            throw failure("invalid_api_key", 401);
                        }
                    } catch (error) {
                        if (!isFailure(error) || !error.status) {
                            throw failure("ledger_unavailable", 503);
                        }
                        if (error.code === "insufficient_quota") {
                            rememberExhausted(identity, res, error.until);
                        }
                        throw error;
                    }
                }
            };
            checkSubscription();
            const confirmAccess = async () => {
                const denied = await checkMember(header, identity, signal);
                signal.throwIfAborted();
                if (denied) {
                    throw failure(denied === 401 ? "invalid_api_key" : "access_unavailable", denied);
                }
            };
            const allowMedia = async () => {
                await confirmAccess();
                checkSubscription();
            };
            if (upload) {
                const bytes = await read();
                await allowMedia();
                const data = await media.upload(stateOwner, req, bytes, route.endsWith("transcriptions"), signal);
                outcome = "processed";
                reply(res, 200, data);
                return;
            }
            incoming ??= await parse();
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
            const sampling = samplingPolicy(body, req.headers, route);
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
                request.body.input.push({ type: "compaction_trigger" });
            }
            record.model = request.body.model;
            record.affinity = resumed ? "previous_response_id" : key.source;
            record.session = key.id.slice(0, 8);
            if (expectedAccount && Date.now() < authRetryAt) {
                throw failure("upstream_authentication_failed", 503);
            }
            await confirmAccess();
            finishHealth = health.start(scope(identity, record.model));
            const estimate = estimateInput(request.body);
            const predicted = estimate.tokens + Math.min(4096, request.body.max_output_tokens ?? 1024);
            settleRate = rate?.reserve(identity, predicted);
            if (member) {
                try {
                    const images = [
                        ...(request.body.tools ?? []),
                        ...request.body.input.flatMap((i) => (i.type === "additional_tools" ? (i.tools ?? []) : [])),
                    ].filter((t) => t.type === "image_generation");
                    if (identify(header)?.identity !== identity) {
                        throw failure("invalid_api_key", 401);
                    }
                    const hold = monthly.begin(identity, id, record.model, {
                        image: images.length > 0,
                        budget: budgetFor(request.body, images, estimate.budget),
                        idempotencyKey: req.headers["idempotency-key"]?.toString(),
                    });
                    ledgerOpen = true;
                    record.reservedPoints = hold.reserve / 1e6;
                    request.body.max_output_tokens = hold.limit;
                    res.setHeader("x-local-output-limit", String(hold.limit));
                    refresh = setInterval(() => {
                        try {
                            if (monthly.refresh(id)) {
                                return;
                            }
                        } catch {}
                        abort.abort(failure("ledger_unavailable", 503));
                    }, 30000);
                    refresh.unref();
                } catch (e) {
                    if (!isFailure(e) || !e.status) {
                        throw failure("ledger_unavailable", 503);
                    }
                    // A depleted prepaid entitlement cannot be retried like a transient rate limit.
                    if (isFailure(e) && e.code === "insufficient_quota") {
                        rememberExhausted(identity, res, e.until);
                        throw failure("insufficient_quota", 402);
                    }
                    throw e;
                }
            }
            clock = idleClock(idleMs, abort.signal);
            progress = idleClock(progressMs, clock.signal, "upstream_no_progress");
            signal = progress.signal;
            toolResults = request.body.input.filter((i) =>
                ["function_call_output", "custom_tool_call_output", "tool_search_output"].includes(i.type ?? ""),
            ).length;
            const touch = () => {
                record.lastByteAt = Date.now();
                clock?.touch();
            };
            record.stage = "upstream";
            upstreamStart = Date.now() - started;
            providerOutcome = "running";
            const events = await send(request, signal, touch, (h) => {
                for (const k of ["retry-after", "retry-after-ms"]) {
                    const v = h.get(k);
                    if (
                        v &&
                        v.length <= 64 &&
                        (/^\d+(\.\d+)?$/.test(v) || (k === "retry-after" && Number.isFinite(Date.parse(v))))
                    ) {
                        res.setHeader(k, v);
                    }
                }
            });
            if (body.stream) {
                // Allow a real upstream status until the first SSE event is committed.
                res.setHeader("content-type", "text/event-stream");
                res.setHeader("cache-control", "no-store");
                res.setHeader("x-accel-buffering", "no");
            }
            const write = async (data: string) => {
                if (!res.headersSent && !res.destroyed && req.headers["x-local-recovery"] === "v1") {
                    window = streams.open(stateOwner, res, abort, record, signal);
                }
                if (window) {
                    return window.write(data);
                }
                if (!res.write(data)) {
                    await once(res, "drain", { signal });
                }
            };
            const finishedItems = [];
            for await (const event of events) {
                const e: Draft<ProviderEvent> = event?.response ? { ...event, response: { ...event.response } } : event;
                if (typeof e?.type !== "string" || !/^[-a-zA-Z0-9_.]+$/.test(e.type)) {
                    throw failure("invalid_upstream_event");
                }
                signal.throwIfAborted();
                clock?.touch();
                if (!publicEvent(e.type)) {
                    continue;
                }
                if (
                    e.type?.endsWith(".delta") ||
                    e.type === "response.web_search_call.searching" ||
                    e.type === "response.image_generation_call.generating" ||
                    (e.type === "response.image_generation_call.partial_image" &&
                        typeof e.partial_image_b64 === "string" &&
                        e.partial_image_b64.length > 0) ||
                    e.type === "response.output_item.done" ||
                    e.type === "response.completed"
                ) {
                    progress.touch();
                    record.maxProgressGapMs = Math.max(
                        record.maxProgressGapMs ?? 0,
                        Date.now() - (record.lastProgressAt ?? started),
                    );
                    record.lastProgressAt = Date.now();
                    record.firstProgressMs ??= record.lastProgressAt - started;
                }
                record.stage = "stream";
                record.events++;
                record.firstMs ??= Date.now() - started;
                record.lastAt = Date.now();
                if (e.type === "response.output_text.delta" && e.delta) {
                    record.firstTextMs ??= Date.now() - started;
                }
                if (e.type === "response.output_item.done" && e.item) {
                    finishedItems.push(e.item);
                }
                const incomplete = e.type === "response.incomplete";
                const terminal = e.type === "response.completed" || incomplete;
                if (["response.failed", "error", "response.cancelled"].includes(e.type)) {
                    throw providerFailure(e);
                }
                if (terminal) {
                    const r = e.response;
                    if (!r || (r.status && r.status !== (incomplete ? "incomplete" : "completed"))) {
                        throw failure("invalid_terminal_response");
                    }
                    if (!r.output?.length) {
                        r.output = finishedItems;
                    }
                    if (!Array.isArray(r.output)) {
                        throw failure("invalid_terminal_response");
                    }
                    providerOutcome = incomplete ? "incomplete" : "completed";
                    // A completed image can precede a truncated text response.
                    // Intermediate snapshots are not settled costs, even when all counts are present.
                    record.usage = meterTools(r, readUsage(r.usage ?? e.usage));
                    if (record.usage?.images && !res.headersSent) {
                        res.setHeader("x-local-generated-images", String(record.usage.images));
                        if (record.usage.imageTokens) {
                            res.setHeader("x-local-image-tokens", String(record.usage.imageTokens));
                        }
                    }
                    r.status = incomplete ? "incomplete" : "completed";
                    if (incomplete) {
                        r.error = null;
                        record.incompleteReason = ["max_output_tokens", "content_filter"].includes(
                            r.incomplete_details?.reason ?? "",
                        )
                            ? (r.incomplete_details?.reason ?? "unknown")
                            : "unknown";
                    }
                    calls = r.output.filter((i) => ["function_call", "custom_tool_call"].includes(i.type)).length;
                    if (compact) {
                        if (incomplete || !r.output.some((i) => i.type === "compaction" && i.encrypted_content)) {
                            throw failure("missing_compaction");
                        }
                        reply(res, 200, {
                            id: r.id,
                            object: "response.compaction",
                            created_at: r.created_at ?? base.created,
                            output: r.output,
                            usage: r.usage,
                        });
                        outcome = "completed";
                        return;
                    }
                    if (body.store === true && !incomplete) {
                        try {
                            histories.remember(body, key, r, stateOwner);
                            r.store = true;
                        } catch (error) {
                            // Failure to keep a volatile copy must not discard completed output.
                            r.store = false;
                            record.storeWarning =
                                isFailure(error) && error.code === "stored_response_too_large"
                                    ? error.code
                                    : "history_unavailable";
                            if (!res.headersSent) {
                                res.setHeader("x-local-store-warning", record.storeWarning);
                            }
                        }
                    }
                }
                if (!chat && e.response) {
                    if (previous) {
                        e.response.previous_response_id = previous;
                    }
                    if (body.store === true && !incomplete && !terminal) {
                        e.response.store = false;
                    }
                }
                if (body.stream) {
                    if (convertMessages) {
                        for (const chunk of convertMessages(e)) {
                            await write("event: " + chunk.type + "\ndata: " + JSON.stringify(chunk) + "\n\n");
                        }
                    } else if (convertChat) {
                        for (const chunk of convertChat(e)) {
                            await write("data: " + JSON.stringify(chunk) + "\n\n");
                        }
                    } else {
                        await write(
                            "event: " +
                                e.type +
                                "\ndata: " +
                                JSON.stringify({ ...e, sequence_number: sequence++ }) +
                                "\n\n",
                        );
                    }
                }
                if (terminal && e.response) {
                    if (imageAPI) {
                        const data = generated(e.response.output).map((i) => ({ b64_json: i.result }));
                        if (!data.length) {
                            throw failure("missing_generated_image");
                        }
                        const usage = e.response.tool_usage?.image_gen ?? e.response.tool_usage?.image_generation;
                        reply(res, 200, { created: base.created, data, usage, parent_usage: e.response.usage });
                    } else if (body.stream) {
                        finish(messages ? "" : "data: [DONE]\n\n");
                    } else {
                        reply(
                            res,
                            200,
                            messages
                                ? messagesResponse(e.response, base)
                                : chat
                                  ? chatResponse(e.response, base)
                                  : e.response,
                        );
                    }
                    outcome = incomplete ? "incomplete" : "completed";
                    return;
                }
            }
            throw failure("upstream_stream_closed");
        } catch (err) {
            if (!req.complete && !req.destroyed) {
                req.resume();
            }
            const reason: unknown = signal.aborted ? signal.reason : err;
            const error = isRecord(reason) ? reason : undefined;
            const cause = error?.["cause"];
            const httpStatus = error?.["status"];
            let status =
                typeof httpStatus === "number" && Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus < 600
                    ? httpStatus
                    : 502;
            let code =
                abort.signal.aborted && error?.["code"] !== "ledger_unavailable"
                    ? "client_cancelled"
                    : failure(
                          error?.["code"] ??
                              (isRecord(cause) ? cause["code"] : undefined) ??
                              (status === 400
                                  ? "invalid_request"
                                  : status === 413
                                    ? "request_too_large"
                                    : "upstream_error"),
                      ).code;
            if (clock && (status === 401 || status === 403)) {
                status = 502;
                code = "upstream_authentication_failed";
            }
            if (
                (isFailure(err) && err.inferenceNotSent) ||
                code === "upstream_authentication_failed" ||
                code === "account_changed"
            ) {
                providerOutcome = "skipped";
                if (expectedAccount && clock && code === "upstream_authentication_failed" && httpStatus !== 403) {
                    authRetryAt = Date.now() + 15000;
                }
            }
            if (["provider_circuit_open", "token_rate_limited"].includes(code) && !res.headersSent) {
                res.setHeader("retry-after", String(error?.["wait"]));
            }
            if (
                !res.headersSent &&
                [
                    "duplicate_image_request",
                    "duplicate_request",
                    "request_exceeds_balance",
                    "file_not_found",
                    "previous_response_not_found",
                ].includes(code)
            ) {
                res.setHeader("x-should-retry", "false");
            }
            if (!res.headersSent && status === 429 && !res.hasHeader("retry-after")) {
                res.setHeader("retry-after", "2");
            }
            record.error = clock ? diagnosticCode(code) : code;
            outcome = abort.signal.aborted ? "cancelled" : String(status);
            if (!res.destroyed || window) {
                const param = clientParameter(error?.["param"], { ...fieldContext, fromUpstream: !!clock });
                if (
                    !res.headersSent &&
                    [
                        "insufficient_quota",
                        "upstream_authentication_failed",
                        "account_changed",
                        "subscription_expired",
                        "model_not_allowed",
                    ].includes(code)
                ) {
                    res.setHeader("x-should-retry", "false");
                }
                const result = fault(status, code, param);
                if (!res.headersSent) {
                    reply(res, status, result);
                } else if (messages) {
                    finish("event: error\ndata: " + JSON.stringify(result) + "\n\n");
                } else if (chat) {
                    finish("data: " + JSON.stringify(result) + "\n\n");
                } else {
                    finish(
                        "event: error\ndata: " +
                            JSON.stringify({ ...result.error, type: "error", sequence_number: sequence }) +
                            "\n\n",
                    );
                }
            }
        } finally {
            progress?.stop();
            clock?.stop();
            clearInterval(refresh);
            finishHealth?.(providerOutcome === "running" ? outcome : (providerOutcome ?? "skipped"));
            const { completed, overload, free, tokens, usageState } = classifyResult({
                provider: providerOutcome,
                status: outcome,
                attempted: !!clock,
                dispatched: upstreamStart != null,
                events: record.events,
                usage: record.usage,
            });
            settleRate?.(tokens);
            if (release) {
                active--;
                release({ overload, completed, ttft: Number(record.firstTextMs) - Number(upstreamStart) });
            } else {
                record.queueMs = queued === undefined ? 0 : Date.now() - queued;
            }
            if (upstreamStart !== undefined) {
                record.upstreamMs = Date.now() - started - upstreamStart;
            }
            if (res.headersSent) {
                record.httpStatus = res.statusCode;
            }
            inFlight.delete(record.id);
            if (ledgerOpen && monthly) {
                try {
                    record.points = monthly.settle(id, record.usage, free);
                    if (record.points == null) {
                        record.billingPending = true;
                    }
                } catch {
                    record.billingPending = true;
                    monthly.retrySettlement?.(id, record.usage, free, monitor?.settlement);
                }
            }
            const row = {
                ...record,
                outcome,
                calls,
                toolResults,
                usageState,
                ms: Date.now() - started,
                maxProgressGapMs: Math.max(
                    record.maxProgressGapMs ?? 0,
                    Date.now() - (record.lastProgressAt ?? started),
                ),
            };
            monitor?.report(row);
            report(row);
        }
    });
    const closeSockets = sockets
        ? attachSocket(
              server,
              (header) => {
                  try {
                      const principal = identify(header);
                      return principal
                          ? { ...principal, connections: schedulingQueue.limitFor(principal.identity) }
                          : null;
                  } catch {
                      return null;
                  }
              },
              checkMember,
              monitor?.rejected,
          )
        : null;
    server.requestTimeout = 30000;
    server.headersTimeout = 5000;
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    if (checkpoint) {
        try {
            const saved = checkpoint.take();
            if (saved) {
                histories.restore(saved.histories);
                media.restore(saved.files);
            }
        } catch {
            console.error("Restart state unavailable. Re-send context and attachments.");
        }
    }
    let closed = false;
    monitor?.attach("http://127.0.0.1:" + portOf(server));
    return {
        models,
        url: "http://127.0.0.1:" + portOf(server) + "/v1",
        close() {
            if (closed) {
                return;
            }
            closed = true;
            schedulingQueue.close();
            rate?.close();
            if (checkpoint) {
                try {
                    checkpoint.save({ histories: histories.exportState(), files: media.exportState() });
                } catch {
                    console.error("Could not save restart state");
                }
            }
            media.close();
            streams.close();
            exhausted.clear();
            histories.clear();
            closeSockets?.();
            server.close();
            server.closeAllConnections();
        },
    };
}
