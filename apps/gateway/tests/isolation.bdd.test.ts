import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Send } from "../src/contracts/wire.ts";
import { failure } from "../src/domain/streaming.ts";
import type { GatewayOptions, Report } from "../src/http/types.ts";
import { newToken, startGateway } from "../src/main.ts";
import { openMonthly } from "../src/service/monthly.ts";
import { replies } from "../tools/support/responses.ts";

import type { TestContext } from "./support/scenario.ts";
import { deliverTurn, lastText, scenario } from "./support/scenario.ts";

const model = "gpt-6.3-astra";
async function setup(
    t: TestContext,
    opts: {
        managementKey?: string;

        scheduling?: GatewayOptions["scheduling"];
        send?: Send;
    } = {},
) {
    const db = await openMonthly(":memory:"),
        a = db.issue("A", "A@example.test"),
        b = db.issue("B", "B@example.test"),
        c = db.issue("C", "C@example.test");
    const rows: Report[] = [],
        started: string[] = [];
    const first = Promise.withResolvers<void>(),
        second = Promise.withResolvers<void>(),
        third = Promise.withResolvers<void>();
    const { promise: gate, resolve: unblock } = Promise.withResolvers<void>();
    const owner = newToken();
    const gw = await startGateway({
        token: owner,
        monthly: db,
        models: [{ id: model, lite: true, effort: "low" }],
        report: (r) => rows.push(r),
        async *send(q) {
            const value = lastText(q.body);
            started.push(value);
            if (started.length === 1) {
                first.resolve();
            }
            if (started.length === 2) {
                second.resolve();
            }
            if (started.length === 3) {
                third.resolve();
            }
            if (value.startsWith("hold")) {
                await gate;
            }
            if (value === "outage") {
                throw failure("provider_unavailable", 503);
            }
            const text = value;
            yield {
                type: "response.completed",
                response: {
                    id: "resp_" + started.length,
                    status: "completed",
                    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
                    usage: {
                        input_tokens: 1000,
                        input_tokens_details: { cached_tokens: 0 },
                        output_tokens: 100,
                        total_tokens: 1100,
                    },
                },
            };
        },
        ...opts,
    });
    t.after(() => {
        unblock();
        gw.close();
        db.close();
    });
    const call = (u: typeof a, input: string, args = {}, signal?: AbortSignal) =>
        u.key.startsWith("sk-web-")
            ? deliverTurn(gw.url, u.key, { model, input, ...args }, signal ?? t.signal)
            : fetch(gw.url + "/responses", {
                  method: "POST",
                  headers: { connection: "close", authorization: "Bearer " + u.key },
                  body: JSON.stringify({ model, input, ...args }),
                  signal: signal ?? null,
              });
    const status = async () =>
        replies.status.parse(
            await (
                await fetch(gw.url + "/status", { headers: { connection: "close", authorization: "Bearer " + owner } })
            ).json(),
        );
    return {
        a,
        b,
        c,
        db,
        call,
        rows,
        started,
        unblock,
        status,
        first: first.promise,
        second: second.promise,
        third: third.promise,
    };
}
scenario(
    "Given Web and API share both slots, When the owner revokes it during the queue, Then other users finish and queued access is denied",
    async (t) => {
        const { call, a, b, db, started, unblock, second } = await setup(t);
        const web = { id: a.id, key: "sk-web-" + "2".repeat(64) };
        db.manage({ action: "link", email: "a@example.test", web: web.key });
        const batch = [call(a, "hold1"), call(web, "hold2")];
        await second;
        batch.push(call(a, "queued"));
        const r = await call(b, "good");
        db.revoke("A");
        unblock();
        const statuses = (await Promise.all(batch)).map((x) => x.status);
        assert.equal(r.status, 200);
        assert.deepEqual(statuses, [200, 200, 401]);
        assert.ok(!started.includes("queued"));
        assert.equal(db.info(a.id).tokens.requests, 2);
    },
);
scenario(
    "Given a queued API request, When the gateway commits a suspension before dispatch, Then the queued request never reaches inference",
    async (t) => {
        const { call, a, db, started, unblock, first, status } = await setup(t, {
            scheduling: { perUser: 1, maxPerUser: 1 },
        });
        db.manage({ action: "link", email: "a@example.test", web: "sk-web-" + "3".repeat(64) });
        const running = call(a, "hold");
        await first;
        const waiting = [call(a, "queued"), call(a, "overflow")];
        assert.equal((await Promise.race(waiting)).status, 429);
        assert.equal((await status()).scheduling.waiting, 1);
        db.manage({ action: "disable", id: a.id, web: "sk-web-" + "3".repeat(64), version: 1 });
        unblock();
        assert.equal((await running).status, 200);
        assert.deepEqual((await Promise.all(waiting)).map((r) => r.status).sort(), [401, 429]);
        assert.deepEqual(started, ["hold"]);
        assert.equal(db.info(a.id).tokens.requests, 1);
        assert.equal(db.info(a.id).reserved_points, 0);
    },
);

scenario(
    "Given a full user queue, When the deadline passes, Then excess work is rejected without any extra reservation",
    async (t, clock) => {
        const {
            a,
            db,
            call,
            started,
            unblock,
            first: ready,
        } = await setup(t, {
            scheduling: { perUser: 1, maxPerUser: 1, waitMs: 110 },
        });
        const first = call(a, "hold");
        await ready;
        const wait = call(a, "wait");
        const extra = call(a, "full");
        const next = await Promise.race([wait, extra]);
        assert.equal(next.status, 429);
        assert.equal(replies.failure.parse(await next.json()).error.code, "gateway_busy");
        clock.tick(110);
        const timed = (await Promise.all([wait, extra])).find((r) => r !== next);
        assert.ok(timed);
        assert.equal(timed.status, 429);
        assert.equal(replies.failure.parse(await timed.json()).error.code, "queue_timeout");
        assert.equal(db.info(a.id).pending, 1);
        assert.deepEqual(started, ["hold"]);
        unblock();
        await first;
        assert.equal(db.info(a.id).reserved_points, 0);
    },
);

scenario(
    "Given opt-in restart recovery, When the gateway reopens, Then stored history remains private to the original account",
    async (t) => {
        const dir = mkdtempSync(join(tmpdir(), "handoff-"));
        const checkpointPath = join(dir, "state.bin");
        const db = await openMonthly(":memory:");
        const a = db.issue("one", "one@example.test"),
            b = db.issue("other", "other@example.test");
        const token = newToken();
        let seen: unknown;
        const start = () =>
            startGateway({
                token,
                checkpointPath,
                monthly: db,
                models: [{ id: model, lite: true, effort: "low" }],
                async *send(q) {
                    seen = q.body.input;
                    yield {
                        type: "response.completed",
                        response: {
                            id: "testhistory",
                            status: "completed",
                            output: [],
                            usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1 },
                        },
                    };
                },
            });
        let g = await start();
        t.after(() => {
            g.close();
            db.close();
            rmSync(dir, { recursive: true, force: true });
        });
        const ask = (user: typeof a, body: object) =>
            fetch(g.url + "/responses", {
                method: "POST",
                headers: { connection: "close", authorization: "Bearer " + user.key },
                body: JSON.stringify({ model, ...body }),
            });
        assert.equal((await ask(a, { input: "private_marker_3231223", store: true })).status, 200);
        g.close();
        const bytes = readFileSync(checkpointPath);
        assert.ok(!bytes.includes("private_marker_3231223") && !bytes.includes(a.key));
        g = await start();
        assert.equal(existsSync(checkpointPath), false);
        const cont = { input: "next", previous_response_id: "testhistory" };
        assert.equal((await ask(b, cont)).status, 400);
        assert.equal((await ask(a, cont)).status, 200);
        assert.ok(JSON.stringify(seen).includes("private_marker_3231223"));
        g.close();
    },
);
scenario(
    "Given a local token limit, When one subscriber depletes it, Then the other subscriber keeps service without a global slowdown",
    async (t, clock) => {
        const { a, b, call, db, started, status } = await setup(t, { scheduling: { tpm: 5000, userTpm: 1500 } });
        const args = { max_output_tokens: 128 };
        assert.equal((await call(a, "first", args)).status, 200);
        const r = await call(a, "blocked", args);
        assert.equal(r.status, 429);
        assert.ok(Number(r.headers.get("retry-after")) > 0);
        assert.equal(replies.failure.parse(await r.json()).error.code, "token_rate_limited");
        assert.equal((await call(b, "second", args)).status, 200);
        assert.equal((await call(b, "oversize", { max_output_tokens: 2048 })).status, 413);
        assert.deepEqual(started, ["first", "second"]);
        const state = await status();
        assert.equal(state.scheduling.limit, 6);
        assert.equal(state.tokenRate.denied, 1);
        for (const u of [a, b]) {
            const info = db.info(u.id);
            assert.equal(info.tokens.requests, 1);
            assert.equal(info.used_points, 1.2);
            assert.equal(info.reserved_points + info.pending, 0);
        }
        clock.tick(Number(r.headers.get("retry-after")) * 1000);
        assert.equal((await call(a, "retry", args)).status, 200);
    },
);

scenario(
    "Given a provider rate limit, When a request is rejected, Then capacity falls and healthy traffic restores it",
    async (t, clock) => {
        const { call, a, status } = await setup(t, {
            scheduling: { userTpm: 1300 },
            async *send(request) {
                if (lastText(request.body) === "try") {
                    throw failure("rate_limit_exceeded", 429);
                }
                await clock.tickAsync(2000);
                yield { type: "response.output_text.delta", delta: "ok" };
                yield {
                    type: "response.completed",
                    response: {
                        id: "recovered",
                        output: [],
                        usage: {
                            input_tokens: 20,
                            output_tokens: 1,
                            total_tokens: 21,
                            input_tokens_details: { cached_tokens: 0 },
                        },
                    },
                };
            },
        });
        for (let i = 0; i < 3; i++) {
            const r = await call(a, "try", { max_output_tokens: 128 });
            assert.equal(r.status, 429);
            assert.equal(replies.failure.parse(await r.json()).error.code, "rate_limit_exceeded");
        }
        const state = await status();
        assert.equal(state.scheduling.limit, 4);
        assert.equal(state.scheduling.reductions, 1);
        assert.equal(state.tokenRate.denied, 0);
        await clock.tickAsync(10000);
        for (let n = 0; n < 6; n++) {
            assert.equal((await call(a, "ok", { max_output_tokens: 128 })).status, 200);
        }
        assert.equal((await status()).scheduling.limit, 5);
    },
);

scenario(
    "Given distinct key limits, When one key fills its slot, Then only that key waits and another can run three requests",
    async (t) => {
        const { db, call, first, second, third, started, unblock } = await setup(t, { scheduling: { maxPerUser: 1 } });
        const one = db.issue("one", "one@example.test", { concurrency: 1 });
        const three = db.issue("three", "three@example.test", { concurrency: 3 });
        const hold = call(one, "hold-one");
        await first;
        assert.throws(() => db.setLimits("one", { points: 1 }), { code: "allowance_in_use" });
        const waiting = [call(one, "wait"), call(one, "overflow")];
        const overflow = await Promise.race(waiting);
        assert.equal(overflow.status, 429);
        assert.equal(replies.failure.parse(await overflow.json()).error.code, "gateway_busy");
        const another = call(three, "hold-two");
        await second;
        const last = call(three, "hold-three");
        await third;
        const quick = await call(three, "quick");
        assert.equal(quick.status, 200);
        assert.equal(db.info(one.id).pending, 1);
        assert.ok(!started.includes("wait") && !started.includes("overflow"));
        db.setLimits("one", { concurrency: 2 });
        assert.equal((await call(three, "next")).status, 200);
        assert.deepEqual((await Promise.all(waiting)).map((r) => r.status).sort(), [200, 429]);
        unblock();
        assert.deepEqual(
            (await Promise.all([hold, another, last])).map((r) => r.status),
            [200, 200, 200],
        );
    },
);

scenario(
    "Given a time-limited key with one slot, When it expires during a queue wait, Then no queued work is billed or sent upstream",
    async (t, clock) => {
        const { call, db, first, unblock, started, b, status } = await setup(t);
        const key = db.issue("trial", "trial@example.test", { days: 7, concurrency: 1 });
        const running = call(key, "hold1");
        await first;
        const waiting = call(key, "queued");
        assert.equal((await call(b, "good")).status, 200);
        assert.equal((await status()).scheduling.waiting, 1);
        clock.setSystemTime(Date.parse(db.info(key.id).expires_at));
        unblock();
        assert.equal((await running).status, 200);
        assert.equal((await waiting).status, 403);
        assert.deepEqual(started, ["hold1", "good"]);
        assert.equal(db.info(key.id).tokens.requests, 1);
    },
);
