import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { events } from "../../src/contracts/events.ts";
import { startLink } from "../../src/http/client-link.ts";
import type { Report } from "../../src/http/types.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { currentAccount, post } from "../../src/provider/direct.ts";
import { loadModels } from "../../src/provider/models.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import { expectValue, measuredCost } from "../support/acceptance.ts";
import { replies } from "../support/responses.ts";

type Member = { readonly id: number; readonly key: string };
type Sent = { key: string; at: number; returned?: string | undefined };

// Live, synthetic prompts only. Disposable members and a separate SQLite ledger.

process.umask(0o077);
const baseline = process.argv.includes("--baseline");
const capacity = baseline ? 3 : 5;
const dest = "audit-results/concurrency5";
const model = "gpt-6.3-astra",
    db = await openMonthly(":memory:"),
    owner = newToken();
const members = Array.from({ length: 6 }, (_, i) => db.issue("client" + i, "client" + i + "@example.test"));
const empty = db.issue("low", "low@example.test"),
    revoked = db.issue("revoked", "revoked@example.test");
const rows: Report[] = [],
    jobs: { status: number; expect: number; exact: boolean | undefined }[] = [],
    sent: Sent[] = [];
let concurrent = 0,
    peak = 0,
    bySession = new Map(),
    maxUser = 0;
const spec = (await loadModels()).find((m) => m.id === model);
if (!spec) {
    throw Error("Requested model is unavailable");
}
const gw = await startGateway({
    token: owner,
    scheduling: baseline ? { capacity } : undefined,
    monthly: db,
    expectedAccount: currentAccount(),
    models: [spec],
    report: (r) => rows.push(r),
    async *send(q, ...args) {
        assert.equal(q.body.model, model);
        assert.equal(q.body.reasoning?.effort, "low");
        const key = q.body.prompt_cache_key;
        bySession.set(key, (bySession.get(key) ?? 0) + 1);
        maxUser = Math.max(maxUser, bySession.get(key));
        peak = Math.max(peak, ++concurrent);
        const s: Sent = { key, at: Date.now() };
        sent.push(s);
        try {
            for await (const ev of await post(q, ...args)) {
                if (ev.type === "response.completed") {
                    s.returned = ev.response?.model;
                }
                yield ev;
            }
        } finally {
            concurrent--;
            bySession.set(key, bySession.get(key) - 1);
        }
    },
});
const link = await startLink({ base: gw.url });
const status = async () =>
    replies.status.parse(
        await (
            await fetch(gw.url + "/status", {
                signal: AbortSignal.timeout(10000),
                headers: { authorization: "Bearer " + owner },
            })
        ).json(),
    );
const header = (u: Member) => ({ authorization: "Bearer " + u.key, "content-type": "application/json" });
const usage = async (u: Member) =>
    replies.plan.parse(
        await (await fetch(link.url + "/usage", { signal: AbortSignal.timeout(10000), headers: header(u) })).json(),
    );
async function run(
    u: Member,
    round: string,
    n: number,
    expect = 200,
    previous?: { id?: string | undefined; tag: string },
) {
    const tag = "ID" + randomBytes(5).toString("hex");
    const stream = n % 2 === 1;
    const req = {
        model,
        input: previous
            ? "Return only the reference I gave you."
            : "Remember " + tag + ". Reply with only that reference.",
        instructions: "Echo the requested reference exactly, without punctuation.",
        store: true,
        previous_response_id: previous?.id,
        reasoning: { effort: "low" },
        max_output_tokens: 128,
        prompt_cache_key: "same-declared-id",
        stream,
    };
    const start = Date.now();
    const r = await fetch((stream ? link.url : gw.url) + "/responses", {
        method: "POST",
        headers: header(u),
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(90000),
    });
    let text = "",
        id: string | undefined,
        error: unknown;
    if (!r.ok) {
        error = replies.failure.parse(await r.json()).error?.code;
    } else if (stream) {
        for await (const e of events(r.body)) {
            if (e.type === "response.output_text.delta") {
                text += e.delta;
            }
            if (e.type === "response.completed") {
                id = e.response?.id;
            }
            if (e.type === "error") {
                error = e.code;
            }
        }
    } else {
        const data = replies.generation.parse(await r.json());
        id = data.id;
        text = data.output
            .flatMap((i) => i.content ?? [])
            .map((v) => v.text ?? "")
            .join("");
    }
    const row = rows.find((x) => x.id === r.headers.get("x-request-id"));
    const job = {
        round,
        user: u.id,
        stream,
        status: r.status,
        expect,
        ms: Date.now() - start,
        queue_ms: row?.queueMs,
        service_ms: row ? row.ms - (row.queueMs ?? 0) : undefined,
        first_ms: row?.firstMs,
        error,
        exact: r.status === 200 ? !!id && text.trim() === (previous?.tag ?? tag) : undefined,
    };
    jobs.push(job);
    assert.equal(r.status, expect, JSON.stringify(job));
    if (expect === 200) {
        assert.ok(job.exact, JSON.stringify(job));
    }
    return { id, tag };
}
async function group(tasks: ReturnType<typeof run>[]) {
    const out = await Promise.allSettled(tasks);
    for (const x of out) {
        if (x.status === "rejected") {
            throw x.reason;
        }
    }
    return out.flatMap((x) => (x.status === "fulfilled" ? [x.value] : []));
}
try {
    db.begin(empty.id, "almost", model);
    db.settle("almost", { input: 0, cached: 0, output: 249999 });
    await group([
        run(empty, "insufficient", 0, 402),
        run(empty, "insufficient", 1, 402),
        run(empty, "insufficient", 2, 402),
    ]);
    assert.equal(sent.length, 0);
    const start = Date.now();
    const burst = Array.from({ length: 8 }, (_, i) => run(expectValue(members[0]), "burst", i));
    for (let i = 0; i < 50 && (await status()).scheduling.waiting < 5; i++) {
        await sleep(15);
    }
    const busy = await status();
    const held = await usage(expectValue(members[0]));
    assert.equal(busy.scheduling.running, 2);
    assert.ok(held.reserved_points > 0);
    const rest = members.slice(1).map((u, i) => run(u, "peers", i));
    const revoke = run(revoked, "revoked", 0, 401);
    await sleep(50);
    db.revoke("revoked");
    const answers = await group([...burst, ...rest, revoke]);
    const first = [answers[0], ...answers.slice(8, 13)];
    await group(members.map((u, i) => run(u, "cross", i, 400, first[(i + 1) % 6])));
    await group(members.map((u, i) => run(u, "recall", i + 1, 200, first[i])));
    await group(members.flatMap((u, i) => [run(u, "mixed", i), run(u, "mixed", i + 1)]));
    const elapsed_ms = Date.now() - start;
    const done = rows.filter((r) => r.outcome === "completed");
    assert.equal(done.length, 31);
    assert.equal(sent.length, 31);
    assert.ok(sent.every((x) => x.returned === model));
    assert.equal(new Set(sent.map((x) => x.key)).size, 6);
    assert.equal(peak, capacity);
    assert.equal(maxUser, 2);
    assert.ok(sent.findIndex((x) => x.key !== expectValue(sent[0]).key) === 2);
    const bills = [];
    for (const u of members) {
        const info = await usage(u),
            batch = done.filter((r) => r.member === u.id);
        const computed = batch.reduce((total, { usage: v }) => total + measuredCost(v), 0) / 1e6;
        assert.equal(info.used_points, computed);
        assert.equal(info.reserved_points, 0);
        assert.equal(info.pending, 0);
        assert.equal(info.tokens.requests, batch.length);
        bills.push({
            user: u.id,
            points: computed,
            requests: batch.length,
            pending: info.pending,
            reserved: info.reserved_points,
        });
    }
    assert.equal(db.info(empty.id).remaining_points, 0.004);
    assert.equal(db.info(revoked.id).used_points, 0);
    const result = {
        model,
        effort: "low",
        members: members.length,
        elapsed_ms,
        completions_per_minute: (60000 * done.length) / elapsed_ms,
        peak,
        maxUser,
        firstBurst: busy.scheduling,
        held: held.reserved_points,
        sends: sent.length,
        completed: done.length,
        bills,
        jobs,
    };
    mkdirSync(dest, { recursive: true });
    writeFileSync(dest + "/live-" + capacity + ".json", JSON.stringify(result, null, 2) + "\n");
    console.log(
        "PASS",
        result.completed,
        "generations",
        jobs.length,
        "requests",
        peak,
        "max concurrency",
        maxUser,
        "per key",
    );
} catch (e) {
    if (!(e instanceof Error)) {
        throw e;
    }
    console.error(
        e.message,
        JSON.stringify(jobs.filter((x) => x.status !== x.expect || x.exact === false)).slice(0, 900),
    );
    process.exitCode = 1;
} finally {
    link.close();
    gw.close();
    db.close();
}
