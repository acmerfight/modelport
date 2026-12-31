import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { events } from "../contracts/events.ts";
import type { Models, Send } from "../contracts/wire.ts";
import { standardTier } from "../domain/service-tier.ts";
import { failure } from "../domain/streaming.ts";
import { deadline } from "../infrastructure/deadline.ts";
import { codexBody, codexResponse } from "../provider/direct.ts";
import { compatibleVersion, selectableModels } from "../provider/models.ts";
import type { Grant, Tokens } from "../storage/oauth.ts";
import { credentialStore } from "../storage/oauth.ts";
import type { AuthConfig, Launch } from "./oauth-login.ts";
import { authorize, identity } from "./oauth-login.ts";

const defaults = { issuer: "https://auth.openai.com", resource: "https://api.openai.com/v1" };
const terminal = new Set([
    "invalid_grant",
    "invalid_refresh_token",
    "token_expired",
    "refresh_token_expired",
    "refresh_token_invalidated",
    "refresh_token_reused",
]);
const unavailable = () => failure("oauth_temporarily_unavailable", 503);
const required = () => failure("upstream_authentication_failed", 503);
const valid = (s: unknown): s is string => typeof s === "string" && s.length > 0 && !/\s/.test(s);
const granted = (scopes: readonly string[]) =>
    ["resource.invoke", "chatgpt.tokens.use.direct"].every((scope) => scopes.includes(scope));
function account(s: Grant | null) {
    if (s?.workspace) {
        return createHash("sha256").update(s.workspace).digest("hex");
    }
    if (!s?.subject || !s.client) {
        throw required();
    }
    return createHash("sha256")
        .update(JSON.stringify(["oauth", s.client, s.subject]))
        .digest("hex");
}
function check(s: Grant | null, expected: string, codexClient: string | undefined) {
    if (s?.disabled) {
        throw failure("oauth_consent_required", 403);
    }
    if (
        !s?.tokens ||
        (codexClient ? !s.workspace || s.client !== codexClient : s.workspace || !granted(s.tokens.scopes))
    ) {
        throw required();
    }
    if (account(s) !== expected) {
        throw failure("account_changed", 409);
    }
    return s.tokens;
}
function credentials(
    data: {
        readonly refresh_token?: unknown;
        readonly scope?: string;
        readonly access_token?: unknown;
        readonly expires_in: number;
        readonly token_type?: string;
        readonly earliest_refresh_at?: number;
    },
    previous: Tokens | undefined,
    codexClient?: string,
): Tokens | null {
    const refresh = codexClient && data.refresh_token === undefined ? previous?.refresh : data.refresh_token;
    const scopes = typeof data.scope === "string" ? data.scope.split(/\s+/) : (previous?.scopes ?? []);
    if (!codexClient && !granted(scopes)) {
        return null;
    }
    if (
        !valid(data.access_token) ||
        !valid(refresh) ||
        !Number.isSafeInteger(data.expires_in) ||
        data.expires_in < 1 ||
        typeof data.token_type !== "string" ||
        data.token_type.toLowerCase() !== "bearer"
    ) {
        throw unavailable();
    }
    const lifetime = data.expires_in * 1000;
    if (!Number.isFinite(new Date(Date.now() + lifetime).getTime())) {
        throw unavailable();
    }
    const expires = Date.now() + lifetime;
    const earliest =
        typeof data.earliest_refresh_at === "number" && Number.isFinite(data.earliest_refresh_at)
            ? data.earliest_refresh_at * 1000
            : 0;
    return {
        access: data.access_token,
        refresh,
        expires,
        scopes,
        refreshAt: Math.min(expires, Math.max(earliest, expires - Math.min(120000, lifetime / 10))),
    };
}
async function authRequest(url: string, form?: Record<string, string>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    try {
        const res = await fetch(url, {
            redirect: "error",
            signal: deadline(10000, signal),
            ...(form ? { method: "POST", body: new URLSearchParams(form) } : {}),
        });
        const body = await res.text();
        return { status: res.status, data: body ? JSON.parse(body) : {} };
    } catch {
        signal?.throwIfAborted();
        throw unavailable();
    }
}

export function modelPortAuth(directory: string, config: AuthConfig = defaults) {
    const { issuer, resource, codexClient } = config;
    const store = credentialStore(directory);
    async function discovery(field: string, signal?: AbortSignal) {
        const { status, data } = await authRequest(issuer + "/.well-known/openid-configuration", undefined, signal);
        if (status !== 200 || data.issuer !== issuer || !data[field]?.startsWith(issuer + "/")) {
            throw unavailable();
        }
        return data[field];
    }
    async function exchange(fields: Record<string, string>, signal?: AbortSignal) {
        const { status, data } = await authRequest(
            issuer + (codexClient ? "/oauth/token" : "/api/accounts/oauth/token"),
            codexClient ? fields : { ...fields, resource },
            signal,
        );
        if (!data || typeof data !== "object") {
            throw unavailable();
        }
        if (status === 200) {
            return data;
        }
        if (status === 400 || status === 401) {
            const code = typeof data.error === "string" ? data.error : data.error?.code;
            if (terminal.has(code)) {
                throw required();
            }
            if (code === "invalid_client") {
                throw failure("oauth_client_invalid", 503);
            }
        }
        throw unavailable();
    }
    async function login(launch: Launch, signal?: AbortSignal) {
        const profile = await store.change(
            ({ host, client, version, disabled }) => ({
                host,
                client,
                version,
                disabled,
            }),
            signal,
        );
        if (codexClient) {
            profile.client = codexClient;
        }
        const result = await authorize(config, profile, launch, signal);
        const data = await exchange(
            {
                grant_type: "authorization_code",
                client_id: result.client,
                code: result.code,
                redirect_uri: result.redirect,
                code_verifier: result.verifier,
            },
            signal,
        );
        const keys = await authRequest(await discovery("jwks_uri", signal), undefined, signal);
        if (keys.status !== 200) {
            throw unavailable();
        }
        const claims = await identity(data.id_token, issuer, keys.data, result.client, result.nonce);
        const subject = claims.sub;
        const auth = claims["https://api.openai.com/auth"];
        const workspace =
            codexClient && auth && typeof auth === "object" && "chatgpt_account_id" in auth
                ? auth.chatgpt_account_id
                : undefined;
        if (codexClient && !valid(workspace)) {
            throw failure("oauth_identity_invalid", 403);
        }
        const tokens = credentials(data, undefined, codexClient);
        signal?.throwIfAborted();
        await store.change((s) => {
            if (s.version !== profile.version || (s.subject && (s.subject !== subject || s.workspace !== workspace))) {
                throw failure("account_changed", 409);
            }
            Object.assign(s, {
                subject,
                workspace,
                client: result.client,
                tokens,
                disabled: !tokens,
                version: s.version + 1,
            });
        }, signal);
        if (!tokens) {
            throw failure("oauth_consent_required", 403);
        }
    }
    async function logout(signal?: AbortSignal) {
        signal?.throwIfAborted();
        const grant = await store.change((s) => {
            const current = s.tokens &&
                s.client && {
                    client_id: s.client,
                    token: s.tokens.refresh,
                    token_type_hint: "refresh_token",
                };
            delete s.tokens;
            s.version++;
            return current;
        }, signal);
        if (!grant) {
            return true;
        }
        // Prevent new calls immediately, even if remote revocation is slow.
        try {
            const url = await discovery("revocation_endpoint", signal);
            const revoke = () => authRequest(url, grant, signal);
            let response = await revoke().catch(() => null);
            if (!response || response.status >= 500) {
                await wait(300, undefined, { signal });
                response = await revoke();
            }
            return response.status === 200;
        } catch {
            signal?.throwIfAborted();
            return false;
        }
    }
    async function access(expected: string, signal: AbortSignal, rejected?: string) {
        const cached = check(store.read(), expected, codexClient);
        if (!rejected && Date.now() < cached.refreshAt) {
            return cached.access;
        }
        const outcome = await store.change(async (s) => {
            const old = check(s, expected, codexClient);
            if (rejected ? old.access !== rejected : Date.now() < old.refreshAt) {
                return { access: old.access };
            }
            if ((old.retryAt ?? 0) > Date.now()) {
                return { error: unavailable() };
            }
            try {
                if (!s.client) {
                    throw required();
                }
                const data = await exchange({
                    grant_type: "refresh_token",
                    client_id: s.client,
                    refresh_token: old.refresh,
                });
                s.tokens = credentials(data, old, codexClient);
                s.version++;
                if (!s.tokens) {
                    s.disabled = true;
                    return { error: failure("oauth_consent_required", 403) };
                }
                return { access: s.tokens.access };
            } catch (error) {
                if (error instanceof Error && "code" in error && error.code === "upstream_authentication_failed") {
                    delete s.tokens;
                    s.version++;
                } else {
                    const retryAt = Date.now() + 5000;
                    s.tokens = { ...old, retryAt };
                    if (
                        !rejected &&
                        error instanceof Error &&
                        "code" in error &&
                        error.code === "oauth_temporarily_unavailable" &&
                        Date.now() < old.expires
                    ) {
                        s.tokens = { ...old, retryAt, refreshAt: Math.min(retryAt, old.expires) };
                        return { access: old.access };
                    }
                }
                return { error };
            }
        }, signal);
        if ("error" in outcome) {
            throw outcome.error;
        }
        return outcome.access;
    }
    async function request(
        expected: string,
        path: string,
        signal: AbortSignal,
        body?: unknown,
        headers?: Record<string, string>,
    ) {
        // Refresh can fail before dispatch or after a definitive 401. Neither case generated output.
        const authorizeRequest = async (rejected?: string) => {
            try {
                signal.throwIfAborted();
                const token = await access(expected, signal, rejected);
                signal.throwIfAborted();
                return token;
            } catch (cause) {
                throw Object.assign(
                    failure(
                        cause instanceof Error && "code" in cause ? cause.code : undefined,
                        cause instanceof Error && "status" in cause && typeof cause.status === "number"
                            ? cause.status
                            : 503,
                    ),
                    { cause, inferenceNotSent: true },
                );
            }
        };
        const run = async (token: string) => {
            return fetch(resource + path, {
                redirect: "error",
                signal,
                headers: {
                    ...headers,
                    authorization: "Bearer " + token,
                    accept: body ? "text/event-stream" : "application/json",
                    ...(body ? { "content-type": "application/json" } : {}),
                },
                ...(body ? { method: "POST", body: codexClient ? codexBody(body) : JSON.stringify(body) } : {}),
            });
        };
        const token = await authorizeRequest();
        let res = await run(token);
        // A definitive HTTP rejection before streaming is the only safe retry.
        if (res.status === 401) {
            await res.body?.cancel();
            res = await run(await authorizeRequest(token));
        }
        if (codexClient && body) {
            return res;
        }
        if (!res.ok) {
            await res.body?.cancel();
            if (res.status === 401 || res.status === 403) {
                throw required();
            }
            throw failure("upstream_http_" + res.status, res.status);
        }
        return res;
    }
    async function upstream(): Promise<{
        readonly models: Models;
        readonly expectedAccount: string;
        readonly send: Send;
    }> {
        const s = store.read(),
            expectedAccount = account(s);
        check(s, expectedAccount, codexClient);
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), 25000);
        try {
            const session =
                codexClient && s?.workspace
                    ? { "chatgpt-account-id": s.workspace, originator: "modelport", "user-agent": "modelport/1.0" }
                    : undefined;
            const response = await request(
                expectedAccount,
                codexClient ? "/models?client_version=" + compatibleVersion : "/models",
                timeout.signal,
                undefined,
                session,
            );
            const models = selectableModels(await response.json(), !codexClient);
            if (codexClient) {
                return {
                    models,
                    expectedAccount,
                    async send({ body, headers }, signal, touch, onHeaders) {
                        const res = await request(expectedAccount, "/responses", signal, body, {
                            ...headers,
                            ...session,
                        });
                        return codexResponse(res, touch, onHeaders);
                    },
                };
            }
            return {
                models,
                expectedAccount,
                async send({ body }, signal, touch, onHeaders) {
                    const { client_metadata, max_output_tokens, truncation, ...input } = body;
                    const res = await request(expectedAccount, "/responses", signal, {
                        ...input,
                        service_tier: standardTier,
                        store: false,
                        stream: true,
                    });
                    touch();
                    onHeaders(res.headers);
                    return events(res.body, touch);
                },
            };
        } finally {
            clearTimeout(timer);
        }
    }
    function status() {
        const s = store.read();
        if (!s?.tokens) {
            return { state: s?.disabled ? "consent_required" : s?.subject ? "signed_out" : "unconfigured" };
        }
        return {
            state: s.tokens.expires > Date.now() ? "connected" : "refresh_due",
            expires: new Date(s.tokens.expires).toISOString(),
        };
    }
    function boundAccount() {
        const state = store.read();
        const expected = account(state);
        check(state, expected, codexClient);
        return expected;
    }
    return { login, logout, status, upstream, boundAccount, mode: codexClient ? "codex-oauth" : "oauth" };
}
