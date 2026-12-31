import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { attemptHeader, deliveryPath, managementPath } from "@modelport/contracts";
import { GatewayError } from "../contracts/error.ts";
import { portOf } from "../contracts/network.ts";
import { type Draft, isRecord } from "../contracts/wire.ts";
import { clientParameter, diagnosticCode, errorBody, invalid } from "../domain/api-errors.ts";
import { classifyResult } from "../domain/outcome.ts";
import { budgetFor, estimateInput } from "../domain/pricing.ts";
import { tierError, unsupportedTier } from "../domain/service-tier.ts";
import { failure } from "../domain/streaming.ts";
import { idleClock } from "../infrastructure/idle-clock.ts";
import { fairScheduler } from "../service/fair-scheduler.ts";
import { providerHealth } from "../service/health.ts";
import { mediaStore } from "../service/media.ts";
import { responseState } from "../service/response-state.ts";
import { streamWindows } from "../service/resume.ts";
import { tokenRate } from "../service/token-rate.ts";
import { accessControl } from "./access.ts";
import { requestBodies } from "./body.ts";
import { catalogRoutes } from "./catalog.ts";
import { type Delivery, deliver } from "./delivery.ts";
import { attachSocket } from "./inbound.ts";
import { manage } from "./management.ts";
import { remoteMcp } from "./mcp.ts";
import { messagesError } from "./messages.ts";
import { prepare } from "./prepare.ts";
import { isFailure, reply } from "./reply.ts";
import type { Progress, ServerOptions } from "./types.ts";
export async function serveGateway({
    token,
    toolClient,
    publicOrigin,
    models,
    port = 0,
    send,
    report = () => {},
    idleMs,
    progressMs = 270_000,
    sockets = false,
    scheduling,
    checkpoint,
    expectedAccount,
    authMode = "codex",
    monitor,
    monthly,
    managementKey,
}: ServerOptions) {
    if (!token || token.length < 32) {
        throw new GatewayError("weak_gateway_token", "Expected a strong gateway token");
    }
    const catalog = new Map(models.map((m) => [m.id, m]));
    const identify = accessControl({ token, monthly });
    const media = mediaStore();
    const mcp = remoteMcp(models, toolClient);
    const histories = responseState();
    const streams = streamWindows();
    const stopped = Symbol("stopped");
    const operations = new Map<string, AbortController>();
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
    const schedulingQueue = fairScheduler(scheduling, monthly?.concurrency);
    const rate = scheduling?.tpm === 0 ? null : tokenRate(scheduling);
    const requestBody = requestBodies();
    const health = providerHealth();
    const getCatalog = catalogRoutes({ monthly, models, catalog, scheduling, authMode, health, schedulingQueue, rate });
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
        const protocol = {
            messages: route === "/v1/messages",
            chat: route === "/v1/chat/completions",
            imageAPI: route === "/v1/images/generations",
            compact: route === "/v1/responses/compact",
        };
        const { messages, chat, imageAPI, compact } = protocol;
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
        const abort = new AbortController();
        const delivery: Draft<Delivery> = { sequence: 0, calls: 0, provider: undefined };
        let window: ReturnType<typeof streams.open> | undefined;
        const disconnected = new AbortController();
        res.once("close", () => {
            disconnected.abort();
            if (!window && !delivery.drawing) {
                abort.abort();
            }
        });
        const imageLink = /^\/mcp\/images\/([a-f0-9]{48})\.jpg$/.exec(route);
        if (imageLink && local && (req.method === "GET" || req.method === "HEAD")) {
            try {
                const data = mcp.download(imageLink[1] ?? "");
                if (data) {
                    const disposition = req.url?.endsWith("?download=1") ? "attachment" : "inline";
                    res.writeHead(200, {
                        "content-type": "image/jpeg",
                        "content-disposition": disposition + '; filename="modelport.jpg"',
                        "content-length": data.length,
                        "cache-control": "private, no-store",
                        "referrer-policy": "no-referrer",
                        "x-content-type-options": "nosniff",
                        "x-robots-tag": "noindex, nofollow",
                    });
                    res.end(req.method === "HEAD" ? undefined : data);
                    return;
                }
            } catch {
                return reject(503, "ledger_unavailable");
            }
            return reject(404, "file_not_found");
        }
        if (route === managementPath) {
            return manage(req, res, reject, local, { token, monthly, managementKey });
        }
        if (route === "/mcp" && req.headers.origin !== undefined) {
            return reject(403, "access_denied");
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
        // Bind saved material to the original credential, even if a database is replaced.
        const stateOwner = createHmac("sha256", token)
            .update(
                JSON.stringify([
                    identity,
                    req.headers.authorization?.replace(/^Bearer +/i, "") ?? req.headers["x-api-key"],
                ]),
            )
            .digest("hex");
        if (route === "/mcp") {
            const key = header?.replace(/^Bearer +/i, "");
            if (!member || !key?.startsWith("sk-month-")) {
                return reject(403, "access_denied");
            }
            if (req.method !== "POST") {
                res.setHeader("allow", "POST");
                return reject(405, "method_not_allowed");
            }
            try {
                monthly.checkActive(identity);
                await mcp.serve(req, res, {
                    key,
                    policy,
                    stateOwner,
                    active: monthly.imageGrant(key),
                    origin: publicOrigin ?? "http://127.0.0.1:" + portOf(server),
                    signal: abort.signal,
                    base: "http://127.0.0.1:" + portOf(server) + "/v1",
                });
            } catch (e) {
                if (res.headersSent || res.destroyed) {
                    res.destroy();
                } else if (isFailure(e) && e.status) {
                    reject(e.status, e.code ?? "access_unavailable");
                } else {
                    reject(503, "access_unavailable");
                }
            }
            return;
        }
        const attempt = req.headers[attemptHeader];
        const operationId = stateOwner + "/" + attempt;
        if (attempt !== undefined || route === deliveryPath) {
            if (
                route !== deliveryPath ||
                !member ||
                !header?.startsWith("Bearer sk-web-") ||
                typeof attempt !== "string" ||
                !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(attempt)
            ) {
                return reject(403, "access_denied");
            }
            if (req.method !== "POST") {
                try {
                    if (req.method === "DELETE") {
                        if (!monthly.cancelDelivery(identity, attempt)) {
                            return reject(409, "already_delivered");
                        }
                        operations.get(operationId)?.abort(stopped);
                        res.writeHead(204).end();
                        return;
                    }
                    if (req.method === "PUT") {
                        const outcome = monthly.acknowledge(identity, attempt);
                        if (outcome === "missing") {
                            return reject(404, "file_not_found");
                        }
                        if (outcome === "running") {
                            return reject(409, "delivery_not_ready");
                        }
                        if (outcome === "expired") {
                            return reject(410, "delivery_expired");
                        }
                        res.writeHead(204).end();
                        return;
                    }
                    if (req.method !== "GET") {
                        return reject(405, "method_not_allowed");
                    }
                    const result = monthly.result(identity, attempt);
                    if (!result) {
                        return reject(404, "file_not_found");
                    }
                    res.writeHead(200, { "content-type": "application/json", "cache-control": "private, no-store" });
                    res.end(result);
                    return;
                } catch {
                    return reject(503, "ledger_unavailable");
                }
            }
            if (!req.headers["idempotency-key"]) {
                return reject(403, "access_denied");
            }
        }
        // A Web credential can only submit a metered turn through the receipt protocol.
        if (member && header?.replace(/^Bearer +/i, "").startsWith("sk-web-") && req.method === "POST" && !attempt) {
            return reject(400, "missing_delivery_attempt");
        }
        const persist =
            member && typeof attempt === "string"
                ? (output: readonly unknown[]) => {
                      if (identify(header)?.identity !== identity || abort.signal.aborted) {
                          return false;
                      }
                      return monthly.saveResult(id, output, record.usage);
                  }
                : undefined;
        const streamRoute = /^\/v1\/streams\/([a-f0-9]{40})$/.exec(route);
        if (streamRoute) {
            return streams.handle(req, res, streamRoute[1] ?? "", stateOwner, reject);
        }
        const upload = route === "/v1/files" || route === "/v1/audio/transcriptions";

        const file = /^\/v1\/files\/(file-[0-9a-f]{40})$/.exec(route);
        if (file && req.method === "DELETE") {
            if (!media.remove(stateOwner, file[1] ?? "")) {
                return reject(404, "file_not_found");
            }
            return reply(res, 200, { id: file[1] ?? "", object: "file", deleted: true });
        }
        const detail = /^\/v1\/models\/([^/]+)$/.exec(route);
        const method =
            detail ||
            route === "/v1/models" ||
            route === "/v1/status" ||
            route === "/v1/usage" ||
            route === "/v1/capabilities"
                ? "GET"
                : upload ||
                    imageAPI ||
                    chat ||
                    messages ||
                    compact ||
                    route === "/v1/responses" ||
                    route === deliveryPath
                  ? "POST"
                  : null;
        if (!method) {
            return reject(404, "unknown_endpoint");
        }
        if (req.method !== method) {
            res.setHeader("allow", method);
            return reject(405, "method_not_allowed");
        }
        if (req.method === "GET") {
            return getCatalog(res, reject, route, detail, identity, policy, active, authRetryAt);
        }
        const finish = (data?: string) => {
            if (window) {
                window.end(data);
            } else if (!res.destroyed) {
                res.end(data);
            }
        };
        const started = Date.now();
        const record: Draft<Progress> = {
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
            settleRate: ((actual?: number) => void) | undefined,
            upstreamStart: number | undefined,
            queued: number | undefined;
        // Cancel admission or queue waits when the caller leaves.
        req.once("aborted", () => abort.abort());
        let clock: ReturnType<typeof idleClock> | undefined,
            finishHealth: ReturnType<typeof health.start> | undefined,
            progress: ReturnType<typeof idleClock> | undefined,
            ledgerOpen = false;
        const fieldContext = { chat, legacy: false, prefixed: false };
        let signal = abort.signal;
        let outcome = "failed",
            toolResults = 0;
        let bodyReader: ReturnType<typeof requestBody> | undefined;
        try {
            bodyReader = requestBody(req, upload);
            const decoded = upload ? null : await bodyReader.parse();
            const incoming = decoded?.input;
            if (incoming) {
                const param = unsupportedTier(incoming, messages);
                if (param) {
                    invalid(tierError, param);
                }
                delete incoming["service_tier"];
                delete incoming["speed"];
            }
            record.heavy =
                upload ||
                imageAPI ||
                compact ||
                (decoded?.bytes ?? 0) > 65536 ||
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
            bodyReader.release();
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
            if (!incoming) {
                const bytes = await bodyReader.read();
                checkSubscription();
                const data = await media.upload(stateOwner, req, bytes, route.endsWith("transcriptions"), signal);
                outcome = "processed";
                reply(res, 200, data);
                return;
            }
            const prepared = await prepare(incoming, {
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
                allowMedia: checkSubscription,
                signal,
                protocol,
            });
            const { body, request } = prepared;
            if (
                member &&
                route === "/v1/responses" &&
                header?.replace(/^Bearer +/i, "").startsWith("sk-month-") &&
                req.headers["x-modelport-image-references"] === "v1"
            ) {
                request.body.input = mcp.attach(stateOwner, request.body.input, Date.now());
            }
            if (expectedAccount && Date.now() < authRetryAt) {
                throw failure("upstream_authentication_failed", 503);
            }
            checkSubscription();
            finishHealth = health.start(scope(identity, request.body.model));
            const estimate = estimateInput(request.body);
            const predicted = estimate.tokens + Math.min(4096, request.body.max_output_tokens ?? 1024);
            settleRate = rate?.reserve(identity, predicted);
            if (member) {
                try {
                    const images = [
                        ...(request.body.tools ?? []),
                        ...request.body.input.flatMap((i) => (i.type === "additional_tools" ? (i.tools ?? []) : [])),
                    ].filter((t) => t.type === "image_generation");
                    const hold = monthly.begin(identity, id, request.body.model, {
                        attempt: typeof attempt === "string" ? attempt : undefined,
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
            // A forced image can be silent until its first complete frame.
            const { tool_choice, tools } = request.body;
            const drawing =
                typeof tool_choice === "object"
                    ? tool_choice?.type === "image_generation"
                    : tool_choice === "required" && tools?.length === 1 && tools[0]?.type === "image_generation";
            if (persist) {
                operations.set(operationId, abort);
            }
            if (persist && drawing) {
                delivery.drawing = true;
            }
            clock = idleClock(idleMs ?? (drawing ? progressMs : undefined), abort.signal);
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
            delivery.provider = "running";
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
                if (delivery.drawing && res.destroyed) {
                    return;
                }
                if (!res.headersSent && !res.destroyed && req.headers["x-local-recovery"] === "v1") {
                    window = streams.open(stateOwner, res, abort, record, signal);
                }
                if (window) {
                    return window.write(data);
                }
                if (!res.write(data)) {
                    const drain = AbortSignal.any([signal, disconnected.signal]);
                    try {
                        await once(res, "drain", { signal: drain });
                    } catch (error) {
                        if (!delivery.drawing || !disconnected.signal.aborted) {
                            throw error;
                        }
                    }
                }
            };
            outcome = await deliver(events, prepared, {
                res,
                record,
                histories,
                stateOwner,
                clock,
                progress,
                delivery,
                saveResult: persist,
                write,
                finish,
            });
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
                delivery.provider = "skipped";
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
                    tierError,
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
                            JSON.stringify({ ...result.error, type: "error", sequence_number: delivery.sequence }) +
                            "\n\n",
                    );
                }
            }
        } finally {
            bodyReader?.release();
            progress?.stop();
            clock?.stop();
            clearInterval(refresh);
            finishHealth?.(delivery.provider === "running" ? outcome : (delivery.provider ?? "skipped"));
            const { completed, overload, free, tokens, usageState } = classifyResult({
                provider: delivery.provider,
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
            if (persist && operations.get(operationId) === abort) {
                operations.delete(operationId);
            }
            const unbilled = free || abort.signal.reason === stopped;
            if (ledgerOpen && monthly) {
                try {
                    record.points = monthly.settle(id, record.usage, unbilled);
                    if (record.points == null) {
                        record.billingPending = true;
                    }
                } catch {
                    record.billingPending = true;
                    monthly.retrySettlement?.(id, record.usage, unbilled, monitor?.settlement);
                }
            }
            const row = {
                ...record,
                outcome,
                calls: delivery.calls,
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
            mcp.close();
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
