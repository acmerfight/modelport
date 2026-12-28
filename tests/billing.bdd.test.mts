import assert from "node:assert/strict";
import { once } from "node:events";
import type { RawData, WebSocket } from "ws";
import type { Upstream } from "../src/contracts/wire.mts";
import { localRequire as require } from "../src/dependencies.mts";
import { newToken, startGateway } from "../src/gateway.mts";
import { openMonthly } from "../src/monthly.mts";
import { failure } from "../src/streaming.mts";
import type { TestContext } from "./support/scenario.mts";
import { lastText, required, scenario } from "./support/scenario.mts";

const model = "gpt-6.3-astra";
const usage = {
    input_tokens: 1000,
    input_tokens_details: { cached_tokens: 500 },
    output_tokens: 50,
    total_tokens: 1050,
    output_tokens_details: { reasoning_tokens: 20 },
};

async function fixture(t: TestContext, noQueue = false) {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const db = await openMonthly(":memory:");
    const owner = newToken(),
        a = db.issue("alice"),
        b = db.issue("bob"),
        sent: Upstream["body"][] = [];
    const gw = await startGateway({
        monthly: db,
        token: owner,
        models: [{ id: model, lite: true, levels: ["low"] }, { id: "unpriced" }],
        sockets: true,
        scheduling: noQueue ? { maxPerUser: 0 } : {},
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
        fetch(gw.url + path, {
            headers: { authorization: "Bearer " + key, "content-type": "application/json" },
            method: body ? "POST" : "GET",
            body: body ? JSON.stringify({ model, ...body }) : null,
        });
    return { db, gw, sent, owner, a, b, call, started: started.promise, release: release.resolve };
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
        assert.equal((await (await call(a.key, "/usage")).json()).used_points, 1.86);
        assert.equal(db.info(b.id).used_points, 0.62);
        assert.equal((await call(a.key, "/status")).status, 403);
        assert.equal((await (await call(a.key, "/models")).json()).data.length, 1);
        assert.equal((await (await call(owner, "/models")).json()).data.length, 2);
        assert.equal((await (await call(owner, "/usage")).json()).plan, "local_owner");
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
        assert.equal((await r.json()).error.code, "insufficient_quota");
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
        const turn = (generate: boolean) =>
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
                        ...(generate ? {} : { generate: false }),
                    }),
                );
            });
        await turn(false);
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
        const key = db.issue("custom", { points: 10, concurrency: 1 }).key;
        const usageFor = async (token: string) => (await call(token, "/usage")).json();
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
    "Given unmetered turns, When an operator reconciles verified usage or waives a turn, Then only the original period is settled once",
    async (t, clock) => {
        const { db, owner, a, b, call } = await fixture(t);
        assert.equal((await call(a.key, "/responses", { input: "missing" })).status, 502);
        db.begin(b.id, "live", model);
        const reviews = async () => (await (await call(owner, "/status")).json()).pending_review;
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
    async (t) => {
        const { db, a, b, owner, gw, call, started, release } = await fixture(t, true);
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
    },
);

scenario(
    "Given a seven-day key, When clients discover and select models, Then its defaults and allowlist apply only to that key until expiry",
    async (t, clock) => {
        const db = await openMonthly(":memory:");
        const sol = "gpt-6.2-sol",
            other = "gpt-6-luna";
        const options = { points: 10000, days: 7, models: [model, sol], defaultModel: model, effort: "medium" };
        assert.throws(() => db.issue("bad", { ...options, models: [sol] }), { code: "invalid_policy" });
        const trial = db.issue("trial", options);
        const regular = db.issue("regular");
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
        const call = (path: string, body?: object, key = trial.key) =>
            fetch(gw.url + path, {
                method: body ? "POST" : "GET",
                headers: { authorization: "Bearer " + key, connection: "close" },
                body: body ? JSON.stringify(body) : null,
            });
        const list = await (await call("/models")).json();
        assert.deepEqual(
            list.data.map((m: { id: string }) => m.id),
            [model, sol],
        );
        assert.deepEqual(
            list.models.map((m: { slug: string }) => m.slug),
            [model, sol],
        );
        assert.equal((await call("/models/" + other)).status, 404);
        assert.equal((await (await call("/capabilities")).json()).data.length, 2);
        assert.equal((await (await call("/models", undefined, regular.key)).json()).data.length, 3);
        const balance = await (await call("/usage")).json();
        assert.equal(balance.included_points, 10000);
        assert.equal(balance.default_model, model);
        assert.equal(balance.default_effort, "medium");
        assert.equal(balance.max_concurrency, 2);
        assert.deepEqual(balance.allowed_models, [model, sol]);
        assert.equal(Date.parse(balance.expires_at) - Date.parse(balance.starts_at), 7 * 86400000);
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
            headers: { authorization: "Bearer " + trial.key },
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
        assert.throws(() => db.renew("trial"), { code: "key_expired" });
        assert.equal(sent.length, 4);
        assert.equal((await call("/models", undefined, regular.key)).status, 200);
    },
);
