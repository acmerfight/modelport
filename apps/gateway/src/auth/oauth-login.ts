import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createLocalJWKSet, jwtVerify } from "jose";
import { GatewayError } from "../contracts/error.ts";
import { portOf } from "../contracts/network.ts";
import { failure } from "../domain/streaming.ts";

export type AuthConfig = {
    readonly issuer: string;
    readonly resource: string;
    readonly codexClient?: string;
    readonly port?: number;
};
export type Launch = (url: string) => unknown;

const random = () => randomBytes(32).toString("base64url");
const registration = "dynamic_agent_client";
const scope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
export async function authorize(
    { issuer, resource, codexClient, port }: AuthConfig,
    profile: { readonly host: string; readonly disabled?: boolean | undefined; readonly client: string | undefined },
    launch: Launch,
    signal?: AbortSignal,
) {
    const state = random(),
        nonce = random(),
        verifier = random();
    const { resolve, reject, promise } = Promise.withResolvers<{ readonly client: string; readonly code: string }>();
    const server = createServer((req, res) => {
        res.setHeader("cache-control", "no-store");
        res.setHeader("referrer-policy", "no-referrer");
        const host = "127.0.0.1:" + portOf(server);
        if (req.method !== "GET" || req.headers.host !== host || !req.url?.startsWith("/auth/callback?")) {
            res.writeHead(404).end();
            return;
        }
        const params = new URLSearchParams(req.url.split("?").slice(1).join("?"));
        if (
            params.get("state") !== state ||
            ["state", "code", "client_id", "error", "iss"].some((k) => params.getAll(k).length > 1)
        ) {
            res.writeHead(400).end();
            return;
        }
        const client = params.get("client_id") ?? profile.client;
        if (
            params.has("error") ||
            !params.get("code") ||
            !client ||
            client === registration ||
            !/^[-a-zA-Z0-9_.]{1,256}$/.test(client) ||
            (profile.client && profile.client !== client) ||
            (params.has("iss") && params.get("iss") !== issuer)
        ) {
            res.writeHead(400).end("Authorization failed. Return to ModelPort.");
            reject(failure("oauth_authorization_failed", 403));
            return;
        }
        res.end("Return to ModelPort to check the sign-in result.");
        resolve({ client, code: params.get("code") ?? "" });
    });
    try {
        server.listen(port ?? 0, "127.0.0.1");
        await once(server, "listening");
        const redirect = "http://127.0.0.1:" + portOf(server) + "/auth/callback";
        const url = new URL(codexClient ? "/oauth/authorize" : "/api/accounts/authorize", issuer);
        url.search = new URLSearchParams({
            response_type: "code",
            redirect_uri: redirect,
            ...(codexClient
                ? {
                      client_id: codexClient,
                      scope: "openid profile email offline_access",
                      originator: "modelport",
                      id_token_add_organizations: "true",
                      codex_cli_simplified_flow: "true",
                  }
                : {
                      client_id: profile.client ?? registration,
                      ...(!profile.client ? { agent_name_hint: "ModelPort" } : {}),
                      ext_agent_host_id: profile.host,
                      scope,
                      resource,
                  }),
            state,
            nonce,
            code_challenge_method: "S256",
            code_challenge: createHash("sha256").update(verifier).digest("base64url"),
            ...(profile.disabled ? { prompt: "consent" } : {}),
        }).toString();
        const timeout = setTimeout(() => reject(failure("oauth_login_timeout", 408)), 180000);
        const stop = () => reject(failure("oauth_cancelled", 400));
        signal?.addEventListener("abort", stop, { once: true });
        try {
            signal?.throwIfAborted();
            Promise.resolve(launch(url.href)).catch(() => reject(failure("oauth_browser_failed", 503)));
            return { ...(await promise), nonce, redirect, verifier };
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", stop);
        }
    } finally {
        server.close();
        server.closeAllConnections();
    }
}

export async function identity(
    idToken: string,
    issuer: string,
    jwks: Parameters<typeof createLocalJWKSet>[0],
    client: string,
    nonce: string,
) {
    try {
        const { payload } = await jwtVerify(idToken, createLocalJWKSet(jwks), {
            issuer,
            audience: client,
            algorithms: ["RS256"],
            requiredClaims: ["exp", "iat", "sub"],
        });
        if (
            typeof payload.sub !== "string" ||
            !payload.sub ||
            payload["nonce"] !== nonce ||
            (payload["azp"] !== undefined && payload["azp"] !== client) ||
            (Array.isArray(payload.aud) && payload.aud.length > 1 && payload["azp"] !== client)
        ) {
            throw new GatewayError("invalid_command", "Invalid command");
        }
        return payload;
    } catch {
        throw failure("oauth_identity_invalid", 403);
    }
}
