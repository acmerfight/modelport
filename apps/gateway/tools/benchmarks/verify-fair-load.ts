import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { virtualClock } from "@modelport/testing";
import { newToken, startGateway } from "../../src/main.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import { lastText } from "../../tests/support/scenario.ts";
import { expectValue } from "../support/acceptance.ts";
import { replies } from "../support/responses.ts";

// Local HTTP pressure test. Gated synthetic upstream makes overload deterministic.

const model = "gpt-6.3-astra";
async function exercise(name: string, who: number[]) {
    const clock = virtualClock();
    const db = await openMonthly(":memory:");
    const users = new Map([...new Set(who)].map((i) => [i, db.issue("u" + i, "u" + i + "@example.test")]));
    const { promise: latch, resolve: release } = Promise.withResolvers<void>();
    const metrics = [],
        arrivals: number[] = [],
        busy = new Map(),
        key = newToken();
    let count = 0,
        high = 0,
        per = 0;
    const gw = await startGateway({
        token: key,
        models: [{ id: model, lite: true, effort: "low" }],
        monthly: db,
        report: (r) => metrics.push(r),
        async *send(q) {
            const n = +lastText(q.body);
            const u = who[n];
            arrivals.push(n);
            busy.set(u, (busy.get(u) || 0) + 1);
            per = Math.max(per, busy.get(u));
            high = Math.max(high, ++count);
            try {
                await latch;
                clock.tick(5);
                yield {
                    type: "response.completed",
                    response: {
                        id: "response-" + n,
                        model,
                        status: "completed",
                        usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5 },
                        output: [
                            { type: "message", role: "assistant", content: [{ type: "output_text", text: String(n) }] },
                        ],
                    },
                };
            } finally {
                count--;
                busy.set(u, busy.get(u) - 1);
            }
        },
    });
    async function run(u: number, n: number) {
        const res = await fetch(gw.url + "/responses", {
            signal: AbortSignal.timeout(180000),
            method: "POST",
            headers: { authorization: "Bearer " + expectValue(users.get(u)).key },
            body: JSON.stringify({ input: String(n), model, max_output_tokens: 128 }),
        });
        const data = replies.generation.parse(await res.json());
        if (res.status === 200) {
            assert.equal(data.output[0]?.content?.[0]?.text, String(n));
        } else {
            assert.equal(res.status, 429);
            assert.equal(data.error?.code, "gateway_busy");
            assert.ok(res.headers.has("retry-after"));
        }
        return res.status;
    }
    try {
        const all = Promise.all(who.map(run));
        let info: ReturnType<typeof replies.status.parse>["scheduling"] | undefined;
        for (let n = 0; n < 150; n++) {
            const status = replies.status.parse(
                await (
                    await fetch(gw.url + "/status", {
                        signal: AbortSignal.timeout(10000),
                        headers: { authorization: "Bearer " + key },
                    })
                ).json(),
            );
            info = status.scheduling;
            if (info && info.running + info.waiting + metrics.length === who.length) {
                break;
            }
        }
        assert.ok(info);
        assert.equal(info.running + info.waiting + metrics.length, who.length);
        const atPeak = [...users.values()].map((u) => db.info(u.id));
        assert.equal(
            atPeak.filter((x) => x.reserved_points > 0).reduce((a, b) => a + b.pending, 0),
            info.running,
        );
        release();
        const status = await all;
        const ok = status.filter((x) => x === 200).length;
        assert.equal(ok, arrivals.length);
        assert.equal(ok, info.running + info.waiting);
        assert.equal(new Set(arrivals).size, ok);
        assert.equal(high, 6);
        assert.ok(per <= 2);
        assert.equal(info.peakRunning, high);
        assert.equal(info.peakWaiting, info.waiting);
        assert.equal(info.queued, info.waiting);
        assert.equal(info.rejectedGlobal + info.rejectedUser, who.length - ok);
        assert.equal(info.timedOut, 0);
        let total = 0;
        for (const [i, u] of users) {
            const billed = db.info(u.id);
            const requests = arrivals.filter((n) => who[n] === i).length;
            assert.equal(requests, billed.tokens.requests);
            assert.equal(billed.used_points, requests / 10);
            assert.equal(billed.reserved_points + billed.pending, 0);
            total += requests;
            if (name === "one-burst" && i !== 0) {
                assert.equal(requests, 2);
            }
        }
        assert.equal(total, ok);
        return {
            name,
            users: users.size,
            requests: who.length,
            peak: high,
            max_user: per,
            queued: info.waiting,
            success: ok,
            overload: who.length - ok,
            rejectedUser: info.rejectedUser,
            rejectedGlobal: info.rejectedGlobal,
            debits: total,
            duplicates: 0,
            pending: 0,
            remaining_holds: 0,
        };
    } finally {
        release();
        gw.close();
        db.close();
        clock.uninstall();
    }
}
const results = [
    await exercise("one-burst", [...Array(24).fill(0), ...Array.from({ length: 40 }, (_, i) => 1 + Math.floor(i / 2))]),
    await exercise(
        "global-overload",
        Array.from({ length: 96 }, (_, i) => i),
    ),
] as const;
assert.equal(results[0].success, 50);
assert.equal(results[1].success, 54);
mkdirSync("audit-results/concurrency6", { recursive: true });
writeFileSync("audit-results/concurrency6/load.json", JSON.stringify(results, null, 2) + "\n");
console.log(results);
