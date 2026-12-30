import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { modelPortAuth } from "../../src/auth/oauth.ts";
import { portOf } from "../../src/contracts/network.ts";
import type { Body } from "../../src/contracts/wire.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import type { TestContext } from "./scenario.ts";
import { required } from "./scenario.ts";

function initialRevocation(): string | null {
    return null;
}

export async function oauthPeer(t: TestContext, clock: { now: number }, codex = false) {
    const folder = mkdtempSync(join(tmpdir(), "modelport-login-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const key = { ...(await exportJWK(publicKey)), kid: "provider" };
    const model = "gpt-6.3-astra",
        scope = "openid email profile offline_access resource.invoke chatgpt.tokens.use.direct";
    const authorizations: Record<string, string>[] = [];
    const posts: Body[] = [];
    const replies: number[] = [];
    const errors: [number, string][] = [];
    const peer = {
        invalidNonce: false,
        path: join(folder, "session.sqlite"),
        authorizations,
        posts,
        refreshes: 0,
        subject: "owner",
        workspace: "account",
        scope,
        replies,
        errors,
        revoked: initialRevocation(),
    };
    const server = createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) {
            chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks);
        const raw = (req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(bytes) : bytes).toString();
        const form = Object.fromEntries(new URLSearchParams(raw));
        const json = (body: unknown, status = 200) => {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(JSON.stringify(body));
        };
        if (req.url === "/.well-known/openid-configuration") {
            return json({ issuer, jwks_uri: issuer + "/keys", revocation_endpoint: issuer + "/revoke" });
        }
        if (req.url === "/keys") {
            return json({ keys: [key] });
        }
        if (req.url === "/revoke") {
            peer.revoked = required(form["token"]);
            res.writeHead(200);
            res.end();
            return;
        }
        if (req.url === (codex ? "/oauth/token" : "/api/accounts/oauth/token")) {
            assert.equal(form["client_id"], "issued");
            assert.equal(form["resource"], codex ? undefined : issuer + "/v1");
            let id: string | undefined;
            if (form["grant_type"] === "authorization_code") {
                const attempt = required(peer.authorizations.at(-1));
                assert.equal(form["redirect_uri"], attempt["redirect_uri"]);
                assert.equal(
                    createHash("sha256").update(required(form["code_verifier"])).digest("base64url"),
                    attempt["code_challenge"],
                );
                id = await new SignJWT({
                    ...(codex ? { "https://api.openai.com/auth": { chatgpt_account_id: peer.workspace } } : {}),
                    nonce: peer.invalidNonce ? "wrong" : attempt["nonce"],
                })
                    .setProtectedHeader({ alg: "RS256", kid: "provider" })
                    .setSubject(peer.subject)
                    .setAudience("issued")
                    .setIssuer(issuer)
                    .setIssuedAt(clock.now / 1000)
                    .setExpirationTime(clock.now / 1000 + 60)
                    .sign(privateKey);
            } else {
                assert.equal(form["grant_type"], "refresh_token");
                assert.equal(form["refresh_token"], "renew-" + (codex && peer.refreshes === 1 ? 0 : peer.refreshes));
                if (peer.errors.length) {
                    const [status, error] = required(peer.errors.shift());
                    return json({ error }, status);
                }
                peer.refreshes++;
            }
            return json({
                access_token: "access-" + peer.refreshes,
                refresh_token: codex && peer.refreshes === 1 && !id ? undefined : "renew-" + peer.refreshes,
                id_token: id,
                scope: codex ? undefined : peer.scope,
                token_type: "Bearer",
                expires_in: 3600,
            });
        }
        if (req.headers.authorization !== "Bearer access-" + peer.refreshes) {
            return json({}, 401);
        }
        if (codex) {
            assert.equal(req.headers["chatgpt-account-id"], "account");
        }
        if (codex ? req.url?.startsWith("/codex/models?client_version=") : req.url === "/v1/models") {
            return json({
                models: [
                    {
                        slug: model,
                        visibility: "list",
                        display_name: "Astra",
                        supported_reasoning_levels: [{ effort: "low" }],
                        default_reasoning_level: "low",
                    },
                ],
            });
        }
        if (req.url !== (codex ? "/codex/responses" : "/v1/responses")) {
            return json({}, 404);
        }
        peer.posts.push(JSON.parse(raw));
        const code = peer.replies.shift();
        if (code) {
            return json({ error: { message: "sensitive", code: codex ? "unsupported_parameter" : "example" } }, code);
        }
        if (codex) {
            assert.equal(req.headers["session-id"], required(peer.posts.at(-1)).prompt_cache_key);
            const usage = {
                input_tokens: 1600,
                output_tokens: 16,
                total_tokens: 1616,
                input_tokens_details: { cached_tokens: peer.posts.length > 1 ? 1500 : 0 },
            };
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.end(
                "data: " +
                    JSON.stringify({
                        type: "response.completed",
                        response: { id: "resp_" + peer.posts.length, status: "completed", output: [], usage },
                    }) +
                    "\n\n",
            );
            return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
            'data: {"type":"response.completed","response":{"id":"resp_peer","status":"completed","output":[]}}\n\n',
        );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    const issuer = "http://127.0.0.1:" + portOf(server);
    const connect = () =>
        modelPortAuth(folder, {
            issuer,
            resource: issuer + (codex ? "/codex" : "/v1"),
            ...(codex ? { codexClient: "issued", port: 0 } : {}),
        });
    const auth = connect();
    const login = () =>
        auth.login(async (url) => {
            const a = Object.fromEntries(new URL(url).searchParams);
            peer.authorizations.push(a);
            if (codex) {
                assert.equal(new URL(url).pathname, "/oauth/authorize");
                assert.equal(a["resource"], undefined);
                assert.equal(a["client_id"], "issued");
            }
            assert.equal(a["code_challenge_method"], "S256");
            const cb = new URL(required(a["redirect_uri"]));
            cb.search = new URLSearchParams({ state: "forged", code: "code", client_id: "issued" }).toString();
            assert.equal((await fetch(cb)).status, 400);
            cb.searchParams.set("state", required(a["state"]));
            await fetch(cb);
        });
    const start = async () => {
        const token = newToken();
        const monthly = codex ? await openMonthly(":memory:") : undefined;
        const member = monthly?.issue("test", "test@example.test");
        if (monthly) {
            t.after(() => monthly.close());
        }
        const g = await startGateway({ token, oauth: connect(), monthly });
        t.after(() => g.close());
        return {
            balance: () => {
                assert.ok(monthly && member);
                return monthly.info(member.id);
            },
            ask: (args = {}) =>
                fetch(g.url + "/responses", {
                    method: "POST",
                    headers: { authorization: "Bearer " + (member?.key ?? token), "content-type": "application/json" },
                    body: JSON.stringify({ model, input: "hello", stream: true, ...args }),
                }),
        };
    };
    return Object.assign(peer, { auth, login, start });
}
