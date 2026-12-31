import assert from "node:assert/strict";
import { chmodSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { replies } from "../tools/support/responses.ts";
import { oauthPeer } from "./support/oauth.ts";
import { required, scenario } from "./support/scenario.ts";

scenario(
    "Given a fresh installation, When a browser authorizes ModelPort, Then only the verified account can stream and logout revokes its rotated grant",
    async (t, clock) => {
        const p = await oauthPeer(t, clock);
        await p.login();
        assert.match(
            required(required(p.authorizations[0])["ext_agent_host_id"]),
            /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
        assert.equal(statSync(p.path).mode & 0o777, 0o600);
        const g = await p.start();
        const first = await g.ask({ max_output_tokens: 128 });
        assert.equal(first.status, 200);
        assert.equal(first.headers.get("x-local-omitted-params"), "max_output_tokens");
        assert.match(await first.text(), /response.completed/);
        assert.equal(p.posts.length, 1);
        assert.equal(required(p.posts[0])["service_tier"], "default");
        assert.equal(required(p.posts[0]).store, false);
        assert.equal(required(p.posts[0]).stream, true);
        assert.equal(required(p.posts[0]).max_output_tokens, undefined);
        assert.equal(required(p.posts[0]).client_metadata, undefined);
        await clock.tickAsync(3599000);
        const second = await p.start();
        const results = await Promise.all([g.ask(), second.ask(), g.ask()]);
        assert.deepEqual(
            results.map((r) => r.status),
            [200, 200, 200],
        );
        assert.equal(p.refreshes, 1);
        p.subject = "other";
        await assert.rejects(p.login(), { code: "account_changed" });
        assert.equal((await g.ask()).status, 200);
        assert.equal(await p.auth.logout(), true);
        assert.equal(p.revoked, "renew-1");
        assert.equal((await g.ask()).status, 503);
        assert.equal(p.posts.length, 5);
        p.subject = "owner";
        await p.login();
        assert.equal(required(p.authorizations.at(-1))["client_id"], "issued");
        assert.equal(
            required(p.authorizations[0])["ext_agent_host_id"],
            required(p.authorizations.at(-1))["ext_agent_host_id"],
        );
    },
);

scenario(
    "Given a new login, When identity verification or plan consent fails, Then no inference credentials become active",
    async (t, clock) => {
        const p = await oauthPeer(t, clock);
        p.invalidNonce = true;
        await assert.rejects(p.login(), { code: "oauth_identity_invalid" });
        assert.equal(p.auth.status().state, "unconfigured");
        p.invalidNonce = false;
        const scope = p.scope;
        p.scope = "openid email profile";
        await assert.rejects(p.login(), { code: "oauth_consent_required" });
        assert.equal(p.auth.status().state, "consent_required");
        await assert.rejects(p.start(), { code: "oauth_consent_required" });
        p.scope = scope;
        await p.login();
        assert.equal(required(p.authorizations.at(-1))["prompt"], "consent");
        assert.equal(required(p.authorizations.at(-1))["client_id"], "issued");
        const g = await p.start();
        assert.equal((await g.ask({ tools: [{ type: "image_generation" }] })).status, 400);
        assert.equal(p.posts.length, 0);
    },
);
scenario(
    "Given a rotating grant, When refresh is temporarily unavailable or revoked, Then only terminal failure clears credentials",
    async (t, clock) => {
        const p = await oauthPeer(t, clock);
        await p.login();
        const g = await p.start();
        await clock.tickAsync(3600001);
        p.errors.push([503, "invalid_grant"]);
        const r = await g.ask();
        assert.equal(r.status, 503);
        assert.equal(replies.failure.parse(await r.json()).error.code, "oauth_temporarily_unavailable");
        assert.equal((await g.ask()).status, 503);
        assert.equal(p.posts.length, 0);
        await clock.tickAsync(5001);
        assert.equal((await g.ask()).status, 200);
        await clock.tickAsync(3600001);
        p.errors.push([400, "invalid_grant"]);
        const denied = await g.ask();
        assert.equal(denied.status, 503);
        assert.equal(replies.failure.parse(await denied.json()).error.code, "upstream_authentication_failed");
        assert.equal(p.auth.status().state, "signed_out");
        await assert.rejects(p.start(), { code: "upstream_authentication_failed" });
        assert.equal(p.posts.length, 1);
    },
);
scenario(
    "Given concurrent HTTP rejections, When a credential rotates, Then refresh once and never replay an ambiguous generation",
    async (t, clock) => {
        const p = await oauthPeer(t, clock);
        await p.login();
        const g = await p.start();
        p.replies.push(401, 401);
        const answers = await Promise.all([g.ask(), g.ask()]);
        assert.deepEqual(
            answers.map((r) => r.status),
            [200, 200],
        );
        assert.equal(p.refreshes, 1);
        p.replies.push(502);
        const failed = await g.ask();
        assert.equal(failed.status, 502);
        assert.doesNotMatch(await failed.text(), /sensitive|renew-|access-/);
        assert.equal(p.posts.length, 5);
        assert.equal(p.refreshes, 1);
    },
);

scenario(
    "Given an abandoned login, When its callback expires, Then the listener closes and the active grant is unchanged",
    async (t, clock) => {
        const p = await oauthPeer(t, clock);
        await p.login();
        const ready = Promise.withResolvers<string>();
        const expired = assert.rejects(
            p.auth.login((url) => ready.resolve(required(new URL(url).searchParams.get("redirect_uri")))),
            { code: "oauth_login_timeout" },
        );
        const callback = await ready.promise;
        await clock.tickAsync(180000);
        await expired;
        await assert.rejects(fetch(callback));
        assert.equal(p.auth.status().state, "connected");
        const g = await p.start();
        assert.equal((await g.ask()).status, 200);
    },
);

scenario(
    "Given credentials readable by other users, When the gateway starts, Then it refuses the unsafe store without contacting the model",
    async (t, clock) => {
        const p = await oauthPeer(t, clock);
        await p.login();
        chmodSync(p.path, 0o644);
        await assert.rejects(p.start(), { code: "oauth_storage_unsafe" });
        assert.equal(p.posts.length, 0);
    },
);

scenario(
    "Given a separate Codex grant, When a member repeats a prompt after rotation, Then the same cache partition, output limit and usage reach the ledger",
    async (t, clock) => {
        const p = await oauthPeer(t, clock, true);
        await p.login();
        const g = await p.start();
        for (const cached of [0, 1500]) {
            const r = await g.ask({
                instructions: "stable ".repeat(1500),
                max_output_tokens: 16,
                service_tier: cached ? "auto" : "default",
            });
            assert.equal(r.status, 200);
            assert.equal(r.headers.get("x-local-output-limit"), "16");
            assert.match(await r.text(), new RegExp('"cached_tokens":' + cached));
            if (!cached) {
                await clock.tickAsync(3600001);
            }
        }
        assert.equal(p.refreshes, 1);
        assert.equal(p.posts.length, 2);
        assert.ok(required(p.posts[0]).prompt_cache_key);
        assert.equal(required(p.posts[0]).prompt_cache_key, required(p.posts[1]).prompt_cache_key);
        assert.equal(required(p.posts[1]).max_output_tokens, 16);
        for (const post of p.posts) {
            assert.ok(!("service_tier" in post));
        }
        const bill = g.balance();
        assert.equal(bill.tokens.requests, 2);
        assert.equal(bill.used_points, (1700 * 800 + 1500 * 40 + 32 * 4000) / 1e6);
        assert.equal(bill.reserved_points + bill.pending, 0);
        p.replies.push(401);
        const retry = await g.ask({ instructions: "stable ".repeat(1500), max_output_tokens: 16 });
        assert.equal(retry.status, 200);
        await retry.text();
        assert.equal(p.refreshes, 2);
        assert.equal(p.posts.length, 4);
        assert.equal(g.balance().tokens.requests, 3);
        assert.equal(g.balance().pending + g.balance().reserved_points, 0);
        p.replies.push(400);
        const rejected = await g.ask({ instructions: "stable ".repeat(1500) });
        assert.equal(rejected.status, 400);
        assert.equal(replies.failure.parse(await rejected.json()).error.code, "unsupported_parameter");
        assert.equal(g.balance().used_points, (1800 * 800 + 3000 * 40 + 48 * 4000) / 1e6);
        assert.equal(g.balance().pending + g.balance().reserved_points, 0);
        p.workspace = "other";
        await assert.rejects(p.login(), { code: "account_changed" });
    },
);

scenario(
    "Given an expired Codex grant, When refresh fails before inference, Then no pending debit remains and the next authorized request settles once",
    async (t, clock) => {
        const p = await oauthPeer(t, clock, true);
        await p.login();
        const g = await p.start();
        await clock.tickAsync(3600001);
        p.errors.push([503, "temporarily_unavailable"]);
        const failed = await g.ask();
        assert.equal(failed.status, 503);
        assert.equal(replies.failure.parse(await failed.json()).error.code, "oauth_temporarily_unavailable");
        assert.equal(p.posts.length, 0);
        const bill = g.balance();
        assert.equal(bill.pending, 0);
        assert.equal(bill.reserved_points + bill.used_points, 0);
        await clock.tickAsync(5001);
        const recovered = await g.ask();
        assert.equal(recovered.status, 200);
        await recovered.text();
        assert.equal(p.posts.length, 1);
        assert.equal(g.balance().tokens.requests, 1);
        assert.equal(g.balance().pending, 0);
        p.replies.push(503);
        assert.equal((await g.ask()).status, 503);
        assert.equal(p.posts.length, 2);
        assert.equal(g.balance().pending, 1);
    },
);

scenario(
    "Given a locked credential store, When the operator cancels logout before the write, Then the active account stays connected",
    async (t, clock) => {
        const p = await oauthPeer(t, clock);
        await p.login();
        const writer = new DatabaseSync(p.path);
        const stop = new AbortController();
        try {
            writer.exec("BEGIN IMMEDIATE");
            const result = assert.rejects(p.auth.logout(stop.signal), { name: "AbortError" });
            await clock.tickAsync(0);
            stop.abort();
            writer.exec("ROLLBACK");
            await clock.tickAsync(51);
            await result;
        } finally {
            writer.close();
        }
        assert.equal(p.auth.status().state, "connected");
        const gateway = await p.start();
        const response = await gateway.ask();
        assert.equal(response.status, 200);
        assert.match(await response.text(), /response.completed/);
    },
);
