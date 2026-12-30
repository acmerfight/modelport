import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { GatewayError } from "../contracts/error.ts";
import { events } from "../contracts/events.ts";
import { client } from "../contracts/request.ts";
import type { Upstream } from "../contracts/wire.ts";
import { isRecord } from "../contracts/wire.ts";
import { safeParameter } from "../domain/api-errors.ts";
import { failure } from "../domain/streaming.ts";
import { deadline } from "../infrastructure/deadline.ts";

export type Provider = {
    readonly http?: (
        url: string,
        options: RequestInit & { readonly headers: Readonly<Record<string, string>> },
    ) => Promise<Response>;
    readonly socket?: (url: string, options: { readonly headers: Readonly<Record<string, string>> }) => WebSocket;
};
export const endpoint = "https://chatgpt.com/backend-api/codex/responses";

export function sessionHeaders(expected?: string) {
    const home = process.env["CODEX_HOME"] || join(homedir(), ".codex");
    let auth: unknown;
    try {
        auth = JSON.parse(readFileSync(join(home, "auth.json"), "utf8"));
    } catch {
        throw failure("upstream_authentication_failed", 503);
    }
    if (!isRecord(auth) || (auth["auth_mode"] && auth["auth_mode"] !== "chatgpt") || !isRecord(auth["tokens"])) {
        throw failure("upstream_authentication_failed", 503);
    }
    const token = auth["tokens"]["access_token"],
        account = auth["tokens"]["account_id"];
    if (typeof token !== "string" || !token || (account != null && typeof account !== "string")) {
        throw failure("upstream_authentication_failed", 503);
    }
    if (expected && (!account || accountKey(account) !== expected)) {
        throw failure("account_changed", 409);
    }
    return {
        authorization: "Bearer " + token,
        ...(account ? { "chatgpt-account-id": account } : {}),
    };
}

const accountKey = (id: string) => createHash("sha256").update(id).digest("hex");
export function currentAccount() {
    const id = sessionHeaders()["chatgpt-account-id"];
    if (!id) {
        throw new GatewayError("invalid_account", "Cannot bind the gateway without a local account");
    }
    return accountKey(id);
}
export async function fetchModelCatalog(version: string, signal?: AbortSignal) {
    const url = new URL("models", endpoint);
    url.searchParams.set("client_version", version);
    const response = await fetch(url, {
        headers: {
            ...sessionHeaders(),
            accept: "application/json",
            "user-agent": client + "/1.0",
            originator: client,
        },
        redirect: "error",
        signal: deadline(8000, signal),
    });
    if (!response.ok) {
        throw new GatewayError("catalog_unavailable", "Model catalog HTTP " + response.status);
    }
    return response.json();
}

export function codexBody(body: unknown) {
    return zstdCompressSync(Buffer.from(JSON.stringify(body)));
}

export async function post(
    { headers, body, expectedAccount }: Upstream,
    signal?: AbortSignal,
    touch?: () => void,
    onHeaders?: (h: Headers) => void,
    provider?: Provider,
) {
    const response = await (provider?.http ?? fetch)(endpoint, {
        method: "POST",
        headers: { ...headers, ...sessionHeaders(expectedAccount) },
        body: codexBody(body),
        redirect: "error",
        signal: signal ?? deadline(120000),
    });
    return codexResponse(response, touch, onHeaders);
}

export async function codexResponse(response: Response, touch?: () => void, onHeaders?: (h: Headers) => void) {
    touch?.();
    onHeaders?.(response.headers);
    if (!response.ok) {
        let detail = "",
            param = null;
        try {
            const obj = await response.json();
            const error = isRecord(obj) && obj["error"];
            param = safeParameter(isRecord(error) ? error["param"] : null);
            const code = isRecord(error) && (error["code"] || error["type"]);
            if (typeof code === "string" && /^[a-z_]{1,60}$/.test(code)) {
                detail = " " + code;
            }
        } catch {}
        throw Object.assign(failure(detail.trim() || "upstream_http_" + response.status, response.status), {
            param,
        });
    }
    return events(response.body, touch);
}
