import assert from "node:assert/strict";
import { once } from "node:events";
import type { RawData, WebSocket } from "ws";
import { z } from "zod";
import { localRequire as require } from "../src/config/dependencies.ts";
import type { Upstream } from "../src/contracts/wire.ts";
import { failure } from "../src/domain/streaming.ts";
import { newToken, startGateway } from "../src/main.ts";
import { openMonthly } from "../src/service/monthly.ts";
import { replies } from "../tools/support/responses.ts";

import type { TestContext } from "./support/scenario.ts";
import { deliverTurn, lastText, required, scenario } from "./support/scenario.ts";

const model = "gpt-6.3-astra";
const usage = {
    input_tokens: 1000,
    input_tokens_details: { cached_tokens: 500 },
    output_tokens: 50,
    total_tokens: 1050,
    output_tokens_details: { reasoning_tokens: 20 },
};

async function fixture(t: TestContext, options: { noQueue?: boolean } = {}) {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const db = await openMonthly(":memory:");
    const owner = newToken(),
        a = db.issue("alice", "alice@example.test"),
        b = db.issue("bob", "bob@example.test"),
        sent: Upstream["body"][] = [];
    const managementKey = "mp-admin-" + "e".repeat(64);
    const gw = await startGateway({
        managementKey,

        monthly: db,
        token: owner,
        models: [{ id: model, lite: true, levels: ["low"] }, { id: "unpriced" }],
        sockets: true,
        scheduling: options.noQueue ? { maxPerUser: 0 } : {},
        async *send(req) {
            sent.push(req.body);
            const txt = req.body.input.at(-1)?.type === "compaction_trigger" ? undefined : lastText(req.body);
            if (txt === "hold") {
                started.resolve();
                await release.promise;
            }
            if (txt === "busy") {
                throw failure("rate_limited", 429);
            }
            if (txt === "missing") {
                return;
            }
            const compact = req.body.input.at(-1)?.type === "compaction_trigger";
            const item = compact
                ? { type: "compaction", encrypted_content: "opaque" }
                : { type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] };
            yield {
                type: "response.completed",
                response: { id: "resp_" + sent.length, status: "completed", output: [item], usage },
            };
        },
    });
    t.after(() => {
        release.resolve();
        gw.close();
        db.close();
    });
    const call = (key: string, path: string, body?: object) =>
        key.startsWith("sk-web-") && body && path === "/responses"
            ? deliverTurn(gw.url, key, { model, ...body }, t.signal)
            : fetch(gw.url + path, {
                  headers: { authorization: "Bearer " + key, "content-type": "application/json" },
                  method: body ? "POST" : "GET",
                  body: body ? JSON.stringify({ model, ...body }) : null,
              });
    const manage = (body: object, secret = managementKey) =>
        fetch(gw.url + "/management/members", {
            method: "POST",
            headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    return { db, gw, sent, owner, a, b, call, manage, started: started.promise, release: release.resolve };
}
scenario(
    "Given two subscribers and the owner, When each uses the gateway, Then charges and available models respect each identity",
    async (t) => {
        const { db, sent, owner, a, b, call } = await fixture(t);
        const input = { input: "hello", prompt_cache_key: "same", store: true };
        assert.equal((await call(a.key, "/responses", input)).status, 200);
        assert.equal((await call(b.key, "/responses", { ...input, previous_response_id: "resp_1" })).status, 400);
        assert.equal((await call(b.key, "/responses", input)).status, 200);
        assert.notEqual(required(sent[0]).prompt_cache_key, required(sent[1]).prompt_cache_key);
        assert.equal((await call(a.key, "/responses/compact", { input: "test" })).status, 200);
        const stream = await call(a.key, "/chat/completions", {
            messages: [{ role: "user", content: "test" }],
            stream: true,
        });
        assert.match(await stream.text(), /DONE/);
        assert.equal(replies.plan.parse(await (await call(a.key, "/usage")).json()).used_points, 1.86);
        assert.equal(db.info(b.id).used_points, 0.62);
        assert.equal((await call(a.key, "/status")).status, 403);
        assert.equal(replies.models.parse(await (await call(a.key, "/models")).json()).data.length, 1);
        assert.equal(replies.models.parse(await (await call(owner, "/models")).json()).data.length, 2);
        assert.equal(replies.owner.parse(await (await call(owner, "/usage")).json()).plan, "local_owner");
        db.revoke("alice");
        assert.equal((await call(a.key, "/usage")).status, 401);
    },
);
scenario(
    "Given rejections and missing usage, When the subscriber exhausts the plan, Then unmeasured work stays pending and retries stop",
    async (t) => {
        const { db, a, call, sent } = await fixture(t);
        const run = (input: string) => call(a.key, "/responses", { input });
        assert.equal((await run("busy")).status, 429);
        assert.equal((await run("missing")).status, 502);
        assert.equal(db.info(a.id).pending, 1);
        assert.equal(db.info(a.id).used_points, 0);
        db.begin(a.id, "limit", model);
        db.settle("limit", { input: 0, cached: 0, output: 250000 });
        const r = await run("blocked");
        assert.equal(r.status, 402);
        assert.equal(r.headers.get("x-local-quota-remaining"), "0");
        assert.equal(r.headers.get("x-should-retry"), "false");
        assert.equal(replies.failure.parse(await r.json()).error.code, "insufficient_quota");
        assert.equal((await run("repeat")).headers.get("x-local-quota-blocked"), "1");
        assert.equal((await call(a.key, "/usage")).status, 200);
        assert.equal(sent.length, 2);
        db.setLimits("alice", { points: 1500 });
        assert.equal((await run("resumed")).status, 200);
        assert.equal(db.info(a.id).used_points, 1000.62);
    },
);
scenario(
    "Given a subscriber WebSocket, When a warmup and a turn precede revocation, Then only the turn is charged and further use is blocked",
    async (t) => {
        const { db, a, gw } = await fixture(t);
        const WS: typeof WebSocket = require("ws");
        const sock = new WS(gw.url.replace("http:", "ws:") + "/responses", {
            headers: { authorization: "Bearer " + a.key },
        });
        t.after(() => sock.terminate());
        await once(sock, "open");
        const turn = (generate: boolean, service_tier?: string) =>
            new Promise<{ type: string; status: number }>((resolve) => {
                const cb = (raw: RawData) => {
                    const e = JSON.parse(raw.toString());
                    if (["response.completed", "error"].includes(e.type)) {
                        sock.off("message", cb);
                        resolve(e);
                    }
                };
                sock.on("message", cb);
                sock.send(
                    JSON.stringify({
                        type: "response.create",
                        model,
                        input: [{ role: "user", content: "test" }],
                        service_tier,
                        ...(generate ? {} : { generate: false }),
                    }),
                );
            });
        for (const generate of [false, true]) {
            assert.partialDeepStrictEqual(await turn(generate, "fast"), {
                status: 400,
                code: "unsupported_service_tier",
                headers: { "x-should-retry": "false" },
                error: { param: "service_tier", type: "invalid_request_error" },
            });
        }
        await turn(false, "auto");
        assert.equal(db.info(a.id).used_points, 0);
        assert.equal((await turn(true)).type, "response.completed");
        assert.equal(db.info(a.id).used_points, 0.62);
        db.revoke("alice");
        assert.equal((await turn(true)).status, 401);
    },
);

scenario(
    "Given a custom key, When limits change and the key renews, Then usage stays intact and the next period inherits its limits",
    async (t, clock) => {
        const { db, a, call } = await fixture(t);
        const key = db.issue("custom", "custom@example.test", { points: 10, concurrency: 1 }).key;
        const usageFor = async (token: string) => replies.plan.parse(await (await call(token, "/usage")).json());
        const initial = await usageFor(key);
        assert.equal(initial.included_points, 10);
        assert.equal(initial.max_concurrency, 1);
        assert.equal((await usageFor(a.key)).included_points, 1000);
        assert.equal((await usageFor(a.key)).max_concurrency, 2);
        assert.equal((await call(key, "/responses", { input: "large", max_output_tokens: 4096 })).status, 402);
        for (const input of ["first", "second"]) {
            assert.equal((await call(key, "/responses", { input, max_output_tokens: 128 })).status, 200);
        }
        assert.throws(() => db.setLimits("custom", { points: 1, concurrency: 2 }), { code: "allowance_in_use" });
        assert.throws(() => db.setLimits("custom", { points: 15, concurrency: 7 }), { code: "invalid_limits" });
        assert.equal((await usageFor(key)).included_points, 10);
        db.setLimits("custom", { points: 20 });
        const updated = await usageFor(key);
        assert.equal(updated.used_points, 1.24);
        assert.equal(updated.remaining_points, 18.76);
        assert.equal(updated.max_concurrency, 1);
        assert.equal(updated.expires_at, initial.expires_at);
        clock.setSystemTime(Date.parse(updated.expires_at));
        db.renew("custom");
        const renewed = await usageFor(key);
        assert.equal(renewed.remaining_points, 20);
        assert.equal(renewed.max_concurrency, 1);
    },
);

scenario(
    "Given a linked subscriber, When the gateway commits suspension, Then direct and Web keys stop before any more work is billed",
    async (t) => {
        const { a, b, db, gw, call, manage, sent } = await fixture(t);
        const web = "sk-web-" + "1".repeat(64);
        assert.equal((await manage({ action: "link", email: "alice@example.test", web })).status, 200);
        assert.equal((await call(a.key, "/usage")).status, 200);
        const WS: typeof WebSocket = require("ws");
        const open = async () => {
            const socket = new WS(gw.url.replace("http:", "ws:") + "/responses", {
                headers: { authorization: "Bearer " + a.key },
            });
            t.after(() => socket.terminate());
            await once(socket, "open");
            return socket;
        };
        const live = [await open(), await open()];
        assert.equal((await manage({ action: "disable", id: a.id, web, version: 1 })).status, 200);
        await assert.rejects(open(), /401/);
        for (const [i, connected] of live.entries()) {
            connected.send(JSON.stringify({ type: "response.create", model, input: [], generate: i === 0 }));
            const [raw] = await once(connected, "message");
            assert.equal(JSON.parse(raw.toString()).status, 401);
        }
        const before = db.info(a.id);
        for (const key of [a.key, web]) {
            assert.equal((await call(key, "/usage")).status, 401);
            assert.equal((await call(key, "/responses", { input: "stop" })).status, 401);
        }
        assert.equal(sent.length, 0);
        assert.deepEqual(db.info(a.id), before);
        assert.equal((await call(b.key, "/usage")).status, 200);
    },
);

scenario(
    "Given a previously issued key linked to a Web account, When Web is absent, Then both credentials share inference and usage until a committed suspension",
    async (t) => {
        const { a, call, manage, db } = await fixture(t);
        const web = "sk-web-" + "c".repeat(64);
        assert.equal((await manage({ action: "link", email: "alice@example.test", web })).status, 200);
        for (const key of [a.key, web]) {
            for (const path of ["/models", "/capabilities", "/usage"]) {
                assert.equal((await call(key, path)).status, 200);
            }
            assert.equal((await call(key, "/responses", { input: "hello" })).status, 200);
        }
        assert.equal(db.info(a.id).used_points, 1.24);
        const cmd = { web, id: a.id, action: "disable", version: 2 };
        assert.equal((await manage(cmd)).status, 200);
        assert.equal((await manage(cmd)).status, 200);
        assert.equal((await manage({ ...cmd, action: "enable", version: 1 })).status, 409);
        for (const key of [a.key, web]) {
            assert.equal((await call(key, "/usage")).status, 401);
        }
        assert.equal((await manage({ ...cmd, action: "enable", version: 3 })).status, 200);
        assert.equal((await manage(cmd)).status, 409);
        assert.equal((await call(a.key, "/usage")).status, 200);
        assert.equal(db.info(a.id).used_points, 1.24);
    },
);
scenario(
    "Given a monthly subscriber, When a verified email gains Web access and the API key rotates, Then one balance survives independent revocation",
    async (t) => {
        const { db, call, owner, manage } = await fixture(t);
        assert.throws(() => db.issue("absent", ""));
        const personal = db.issue("customer", "Alice+web@Example.org");
        assert.throws(() => db.issue("duplicate", "alice+web@example.org"));
        const web = "sk-web-" + "f".repeat(64);
        const link = { action: "link", email: "alice+web@example.org", web };
        for (const secret of [owner, personal.key, web]) {
            assert.equal((await manage(link, secret)).status, 401);
        }
        assert.equal((await manage({ ...link, action: "open", api: true })).status, 409);
        assert.equal((await manage(link)).status, 200);
        assert.equal((await manage({ ...link, web: "sk-web-" + "1".repeat(64) })).status, 409);
        for (const key of [web, personal.key]) {
            assert.equal((await call(key, "/responses", { input: "hello" })).status, 200);
        }
        const total = db.info(personal.id);
        assert.equal(total.tokens.requests, 2);
        assert.equal(total.used_points, 1.24);
        const act = { id: personal.id, web, action: "revoke" };
        assert.equal((await manage({ ...act, id: personal.id + 1 })).status, 409);
        assert.equal((await manage(act)).status, 200);
        assert.equal((await call(personal.key, "/usage")).status, 401);
        assert.equal((await manage({ ...act, action: "rotate" })).status, 409);
        assert.equal((await call(web, "/usage")).status, 200);
        const issue = { ...act, action: "issue" };
        const firstIssue = await manage(issue);
        assert.equal(firstIssue.status, 200);
        const fresh = replies.key.parse(await firstIssue.json());
        assert.equal((await manage(issue)).status, 409);
        assert.equal((await call(fresh.key, "/usage")).status, 200);
        assert.deepEqual(db.info(personal.id), total);
        assert.equal((await manage({ ...act, action: "disable", version: 1 })).status, 200);
        for (const key of [web, fresh.key]) {
            assert.equal((await call(key, "/usage")).status, 401);
        }
        assert.equal((await manage({ ...act, action: "disable", version: 1 })).status, 200);
        assert.equal((await manage({ ...act, action: "rotate" })).status, 409);
        assert.equal((await manage({ ...act, action: "disable", version: 4 })).status, 200);
        assert.equal((await manage({ ...act, action: "disable", version: 4 })).status, 200);
        assert.equal((await manage({ ...act, action: "enable", version: 4 })).status, 409);
        assert.equal((await manage({ ...act, action: "enable" })).status, 400);
        assert.equal((await manage({ ...act, action: "enable", version: 3 })).status, 409);
        assert.equal((await call(web, "/usage")).status, 401);
        assert.equal((await call(fresh.key, "/usage")).status, 401);
        assert.equal((await manage({ ...act, action: "enable", version: 5 })).status, 200);
        assert.equal((await manage({ ...act, action: "disable", version: 4 })).status, 409);
        for (const key of [web, fresh.key]) {
            assert.equal((await call(key, "/usage")).status, 200);
        }
        assert.equal((await call(personal.key, "/usage")).status, 401);
        assert.deepEqual(db.info(personal.id), total);
    },
);

scenario(
    "Given a retried invitation, When two requests open the same email, Then only one API key, subscription and quota are created",
    async (t) => {
        const { manage, call } = await fixture(t);
        const command = {
            action: "open",
            email: "invite@example.test",
            web: "sk-web-" + "8".repeat(64),
            points: 12,
            api: true,
        };
        const grants = await Promise.all([manage(command), manage(command)]);
        const records = replies.grants.parse(await Promise.all(grants.map((r) => r.json())));
        assert.equal(records[0].id, records[1].id);
        assert.equal(records.filter((r) => r.key).length, 1);
        assert.equal((await manage({ ...command, email: "other@example.test" })).status, 409);
        assert.equal((await manage({ ...command, web: "sk-web-" + "9".repeat(64) })).status, 409);
        const first = replies.plan.parse(await (await call(command.web, "/usage")).json());
        assert.equal(first.remaining_points, 12);
        const issued = records.find((r) => r.key);
        assert.ok(issued?.key);
        const member = { id: issued.id, web: command.web };
        const status = async () => (await manage({ ...member, action: "status", versioned: true })).json();
        const version = z.object({ keyVersion: z.int().nonnegative() });
        assert.deepEqual(await (await manage({ ...member, action: "status" })).json(), { id: issued.id, api: true });
        const original = version.parse(await status());
        const rotate = await manage({ ...member, action: "rotate", keyVersion: original.keyVersion });
        const key = replies.key.parse(await rotate.json()).key;
        assert.equal((await call(issued.key, "/usage")).status, 401);
        for (const action of ["revoke", "rotate"]) {
            assert.equal((await manage({ ...member, action, keyVersion: original.keyVersion })).status, 409);
        }
        assert.deepEqual(await (await call(key, "/usage")).json(), first);
        const current = version.parse(await status());
        assert.notEqual(current.keyVersion, original.keyVersion);
        assert.equal((await manage({ ...member, action: "revoke", keyVersion: current.keyVersion })).status, 200);
        assert.equal((await call(key, "/usage")).status, 401);
    },
);

scenario(
    "Given a temporary personal key, When the test ends early or reaches its deadline, Then the old credential stays invalid without changing the balance",
    async (t, clock) => {
        const { db, call } = await fixture(t);
        const email = "trial@example.test";
        const t1 = db.issue("trial", email, { points: 5, trial: true });
        const before = replies.plan.parse(await (await call(t1.key, "/usage")).json());
        assert.equal(before.included_points, 5);
        clock.tick(86400000);
        assert.equal((await call(t1.key, "/usage")).status, 401);
        const fresh = db.rotate(email, true);
        assert.deepEqual(await (await call(fresh, "/usage")).json(), before);
        db.revoke(email);
        assert.equal((await call(fresh, "/usage")).status, 401);
        assert.equal((await call(t1.key, "/usage")).status, 401);
    },
);

scenario(
    "Given unmetered turns, When an operator reconciles verified usage or waives a turn, Then only the original period is settled once",
    async (t, clock) => {
        const { db, owner, a, b, call } = await fixture(t);
        assert.equal((await call(a.key, "/responses", { input: "missing" })).status, 502);
        db.begin(b.id, "live", model);
        const reviews = async () => replies.reviews.parse(await (await call(owner, "/status")).json()).pending_review;
        assert.equal(await reviews(), 1);
        const row = required(db.listPending()[0]);
        assert.equal(row["name"], "alice");
        const request = String(row["request"]);
        const verified = { input: 1000, cached: 500, output: 50 };
        assert.throws(() => db.reconcile("bob", "live", "waive"), { code: "not_reviewable" });
        assert.throws(() => db.reconcile("bob", request, verified), { code: "not_reviewable" });
        assert.throws(() => db.reconcile("alice", request, { ...verified, cached: 1001 }), { code: "invalid_usage" });
        assert.equal(db.info(a.id).used_points, 0);
        clock.setSystemTime(Date.parse(db.info(a.id).expires_at));
        db.renew("alice");
        db.revoke("bob");
        assert.equal(await reviews(), 2);
        const receipt = db.reconcile("alice", request, verified);
        assert.equal(receipt.period, row["period"]);
        assert.equal(receipt.charged_points, 0.62);
        assert.equal(db.info(a.id).used_points, 0);
        assert.throws(() => db.reconcile("alice", request, verified), { code: "not_reviewable" });
        assert.equal(db.reconcile("bob", "live", "waive").charged_points, 0);
        db.settle("live", verified);
        assert.equal(db.info(b.id).used_points, 0);
        assert.equal(await reviews(), 0);
    },
);

scenario(
    "Given a subscriber with six slots, When opening sockets and lowering the limit, Then new upgrades respect the same live limit as HTTP",
    async (t, clock) => {
        const { db, a, b, owner, gw, call, started, release } = await fixture(t, { noQueue: true });
        const WS: typeof WebSocket = require("ws");
        const open = async (key = a.key) => {
            const sock = new WS(gw.url.replace("http:", "ws:") + "/responses", {
                headers: { authorization: "Bearer " + key },
            });
            t.after(() => sock.terminate());
            await once(sock, "open");
            return sock;
        };
        db.setLimits("alice", { concurrency: 6 });
        const first = await open();
        const rest = await Promise.all(Array.from({ length: 5 }, () => open()));
        await assert.rejects(open(), /429/);
        await open(b.key);
        await open(b.key);
        await assert.rejects(open(b.key), /429/);
        await assert.rejects(open(owner), /503/);
        db.setLimits("alice", { concurrency: 1 });
        for (const ws of rest) {
            ws.close();
            await once(ws, "close");
        }
        await assert.rejects(open(), /429/);
        first.send(JSON.stringify({ type: "response.create", model, input: [{ role: "user", content: "hold" }] }));
        await started;
        assert.equal((await call(a.key, "/responses", { input: "blocked" })).status, 429);
        release();
        const [raw] = await once(first, "message");
        assert.equal(JSON.parse(raw.toString()).type, "response.completed");
        assert.equal((await call(a.key, "/responses", { input: "resumed" })).status, 200);
        assert.equal(db.info(a.id).used_points, 1.24);
        const replaced = db.rotate("alice");
        const prewarm = JSON.stringify({ type: "response.create", generate: false, model, input: [] });
        first.send(prewarm);
        const [denied] = await once(first, "message");
        assert.equal(JSON.parse(denied.toString()).status, 401);
        const second = await open(replaced);
        const current = db.rotate("alice");
        const third = await open(current);
        third.send(prewarm);
        const [created] = await once(third, "message");
        assert.equal(JSON.parse(created.toString()).type, "response.created");
        assert.equal(db.info(a.id).used_points, 1.24);
        second.terminate();
        const closed = once(third, "close");
        db.revoke("alice");
        clock.tick(30000);
        await closed;
    },
);

scenario(
    "Given a seven-day key, When clients discover and select models, Then its defaults and allowlist apply only to that key until expiry",
    async (t, clock) => {
        const db = await openMonthly(":memory:");
        const sol = "gpt-6.2-sol",
            other = "gpt-6-luna";
        const options = { points: 10000, days: 7, models: [model, sol], defaultModel: model, effort: "medium" };
        assert.throws(() => db.issue("bad", "bad@example.test", { ...options, models: [sol] }), {
            code: "invalid_policy",
        });
        const trial = db.issue("trial", "trial@example.test", options);
        let keyInUse = trial.key;
        const regular = db.issue("regular", "reg@example.test");
        const sent: Upstream["body"][] = [];
        const gw = await startGateway({
            token: newToken(),
            monthly: db,
            sockets: true,
            models: [other, model, sol].map((id) => ({ id, lite: true, levels: ["low", "medium"], effort: "low" })),
            async *send(req) {
                sent.push(req.body);
                yield {
                    type: "response.completed",
                    response: { status: "completed", id: "resp_trial", output: [], usage },
                };
            },
        });
        t.after(() => {
            gw.close();
            db.close();
        });
        const call = (path: string, body?: object, key = keyInUse) =>
            fetch(gw.url + path, {
                method: body ? "POST" : "GET",
                headers: { authorization: "Bearer " + key, connection: "close" },
                body: body ? JSON.stringify(body) : null,
            });
        const list = replies.models.parse(await (await call("/models")).json());
        assert.deepEqual(
            list.data.map((m: { id: string }) => m.id),
            [model, sol],
        );
        assert.deepEqual(
            list.models.map((m: { slug: string }) => m.slug),
            [model, sol],
        );
        assert.equal((await call("/models/" + other)).status, 404);
        assert.equal(replies.capabilities.parse(await (await call("/capabilities")).json()).data.length, 2);
        assert.equal(replies.models.parse(await (await call("/models", undefined, regular.key)).json()).data.length, 3);
        const balance = replies.plan.parse(await (await call("/usage")).json());
        assert.equal(balance.included_points, 10000);
        assert.equal(balance.default_model, model);
        assert.equal(balance.default_effort, "medium");
        assert.equal(balance.max_concurrency, 2);
        assert.deepEqual(balance.allowed_models, [model, sol]);
        assert.equal(Date.parse(balance.expires_at) - Date.parse(balance.starts_at), 7 * 86400000);
        const web = "sk-web-" + "f".repeat(64);
        db.manage({ action: "link", email: "trial@example.test", web });
        assert.deepEqual(await (await call("/usage", undefined, web)).json(), balance);
        db.revoke("trial");
        assert.equal((await call("/usage")).status, 401);
        assert.equal((await call("/models/" + other, undefined, web)).status, 404);
        const renewedKey = db.rotate("trial");
        keyInUse = renewedKey;
        assert.deepEqual(await (await call("/usage", undefined, renewedKey)).json(), balance);
        assert.equal((await call("/models/" + other, undefined, renewedKey)).status, 404);
        const input = { input: "hello" };
        assert.equal((await call("/responses", input)).status, 200);
        assert.equal(required(sent[0]).model, model);
        assert.equal(required(sent[0]).reasoning?.effort, "medium");
        assert.equal(
            (
                await call("/chat/completions", {
                    model: sol,
                    reasoning_effort: "low",
                    messages: [{ role: "user", content: "hi" }],
                })
            ).status,
            200,
        );
        assert.equal(required(sent[1]).model, sol);
        assert.equal(required(sent[1]).reasoning?.effort, "low");
        assert.equal((await call("/responses", { model: other, ...input })).status, 403);
        assert.equal((await call("/images/generations", { model: other, prompt: "hello" })).status, 403);
        assert.equal(sent.length, 2);
        assert.equal(db.info(trial.id).used_points, 0.775);
        assert.equal((await call("/responses", { model: other, ...input }, regular.key)).status, 200);
        const WS: typeof WebSocket = require("ws");
        const ws = new WS(gw.url.replace("http:", "ws:") + "/responses", {
            headers: { authorization: "Bearer " + keyInUse },
        });
        t.after(() => ws.terminate());
        await once(ws, "open");
        const frame = async (body: object) => {
            ws.send(JSON.stringify({ type: "response.create", input: [{ role: "user", content: "hi" }], ...body }));
            const [raw] = await once(ws, "message");
            return JSON.parse(raw.toString());
        };
        assert.equal((await frame({ model: other, generate: false })).status, 403);
        assert.equal((await frame({})).type, "response.completed");
        assert.equal(required(sent[3]).reasoning?.effort, "medium");
        clock.setSystemTime(Date.parse(balance.expires_at));
        assert.equal((await call("/responses", input)).status, 401);
        assert.equal((await frame({ model })).status, 401);
        assert.equal((await call("/usage", undefined, web)).status, 401);
        assert.throws(() => db.renew("trial"), { code: "key_expired" });
        assert.equal(sent.length, 4);
        assert.equal((await call("/models", undefined, regular.key)).status, 200);
    },
);

scenario(
    "Given a Web account, When a sender omits the durable delivery protocol, Then the gateway refuses to spend points",
    async (t) => {
        const { a, gw, manage, db } = await fixture(t);
        const web = "sk-web-" + "1".repeat(64);
        assert.equal((await manage({ action: "link", web, email: "alice@example.test" })).status, 200);
        const response = await fetch(gw.url + "/responses", {
            method: "POST",
            headers: { authorization: "Bearer " + web, "content-type": "application/json" },
            body: JSON.stringify({ model, input: "hi" }),
            signal: t.signal,
        });
        assert.equal(response.status, 400);
        assert.equal(db.info(a.id).used_points, 0);
    },
);
scenario(
    "Given a delivered operation, When its original key is retried after monthly renewal, Then the new period cannot be charged for the same request",
    async (t, clock) => {
        const { a, gw, db } = await fixture(t);
        const send = () =>
            fetch(gw.url + "/responses", {
                method: "POST",
                headers: {
                    authorization: "Bearer " + a.key,
                    "content-type": "application/json",
                    "idempotency-key": "stable-operation",
                },
                body: JSON.stringify({ model, input: "hi" }),
                signal: t.signal,
            });
        assert.equal((await send()).status, 200);
        clock.setSystemTime(Date.parse(db.info(a.id).expires_at));
        db.renew("alice");
        assert.equal((await send()).status, 409);
        assert.equal(db.info(a.id).used_points, 0);
    },
);
