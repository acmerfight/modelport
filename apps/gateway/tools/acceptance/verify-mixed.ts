import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { events } from "../../src/contracts/events.ts";
import type { Report } from "../../src/http/types.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { currentAccount } from "../../src/provider/direct.ts";
import { loadModels } from "../../src/provider/models.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import { expectValue, measuredCost } from "../support/acceptance.ts";
import { replies } from "../support/responses.ts";

type Message = { role: string; content: string };
type Job = {
    user: number;
    round: number;
    longCount: number;
    start: number;
    http?: number;
    ttft?: number;
    last?: number;
    returned?: string | undefined;
    exact?: boolean;
    error?: string;
    outcome?: string;
    usage?: Report["usage"];
    effort?: string;
    ms?: number;
};

// Live opt-in benchmark. Isolated accounts, synthetic prompts, no model retries.

const baseline = process.argv.includes("--baseline"),
    model = "gpt-6.3-astra";
const db = await openMonthly(":memory:"),
    owner = newToken(),
    log: (Report & { used?: boolean })[] = [],
    jobs: Job[] = [],
    users = Array.from({ length: 8 }, (_, i) => db.issue("mixed" + i, "mixed" + i + "@example.test"));
const gw = await startGateway({
    token: owner,
    models: [expectValue((await loadModels()).find((x) => x.id === model))],
    monthly: db,
    expectedAccount: currentAccount(),
    scheduling: baseline ? { adaptive: false, prioritize: false, tpm: 0 } : undefined,
    report: (r) => log.push(r),
});
const t0 = Date.now(),
    dest = "audit-results/adaptive";
mkdirSync(dest, { recursive: true });
const label = baseline ? "baseline" : "after";
const schedule = async (i: number) => sleep(Math.max(0, t0 + i - Date.now()));
async function turn(user: number, round: number, input: Message[], longCount = 0) {
    const start = Date.now(),
        job: Job = { user, round, longCount, start: start - t0 };
    const tag = "R" + randomBytes(4).toString("hex");
    const low = 10001 + user * 10000;
    const prompt = longCount
        ? "Output every integer from " +
          low +
          " through " +
          (low + longCount - 1) +
          " inclusive in ascending order, one space between numbers. No abbreviation or extra text."
        : "Return only this reference exactly: " + tag;
    input.push({ role: "user", content: prompt });
    let text = "",
        completed = false;
    try {
        const r = await fetch(gw.url + "/responses", {
            method: "POST",
            headers: { authorization: "Bearer " + expectValue(users[user]).key, "content-type": "application/json" },
            body: JSON.stringify({
                model,
                stream: true,
                reasoning: { effort: "low" },
                max_output_tokens: longCount ? longCount * 3 + 1024 : 128,
                instructions: longCount
                    ? "Provide exactly the requested integer series."
                    : "Reference material for testing. " +
                      "This line is context only. ".repeat(300) +
                      "Follow the latest request exactly.",
                input,
            }),
            signal: AbortSignal.timeout(330000),
        });
        job.http = r.status;
        if (!r.ok) {
            throw Error(replies.failure.parse(await r.json()).error.code);
        }
        for await (const e of events(r.body)) {
            if (e.type === "response.output_text.delta" && e.delta) {
                job.ttft ??= Date.now() - start;
                job.last = Date.now() - start;
                text += e.delta;
            }
            if (e.type === "error") {
                throw Error(e.code);
            }
            if (e.type === "response.completed") {
                completed = true;
                job.returned = e.response?.model;
            }
        }
        job.exact = longCount
            ? text.trim().split(/\s+/).join(" ") ===
              Array.from({ length: longCount }, (_, n) => String(n + low)).join(" ")
            : text.trim() === tag;
        if (!completed) {
            throw Error("no_terminal");
        }
        input.push({ role: "assistant", content: text.trim() });
    } catch (e) {
        if (!(e instanceof Error)) {
            throw e;
        }
        job.error = String(e.message).match(/^[a-z0-9_]+$/i)?.[0] ?? "transport_error";
    }
    const row = log.find((x) => x.member === expectValue(users[user]).id && !x.used);
    if (row) {
        row.used = true;
        Object.assign(job, {
            queue: row.queueMs,
            outcome: row.outcome,
            effort: row.effort,
            usage: row.usage,
            gap: row.maxProgressGapMs,
            points: row.points,
            autoCache: row.autoCache,
        });
    }
    job.ms = Date.now() - start;
    jobs.push(job);
    console.log(user, round, job.outcome, job.ttft, job.ms, job.exact, job.error ?? "");
}
try {
    await Promise.all(
        users.map(async (_, u) => {
            if (u < 4) {
                return turn(u, 1, [], u < 2 ? 2850 : 480);
            }
            const input: Message[] = [];
            for (let n = 0; n < 12; n++) {
                await schedule(450 + n * 13000);
                await turn(u, n + 1, input);
            }
        }),
    );
    const status = replies.status.parse(
        await (
            await fetch(gw.url + "/status", {
                signal: AbortSignal.timeout(10000),
                headers: { authorization: "Bearer " + owner },
            })
        ).json(),
    );
    const summary = {
        model,
        elapsed: Date.now() - t0,
        scheduler: status.scheduling,
        tokenRate: status.tokenRate,
        requests: log.length,
        bills: users.map((u) => {
            const b = db.info(u.id);
            return { used: b.used_points, held: b.reserved_points, pending: b.pending, requests: b.tokens.requests };
        }),
        jobs,
    };
    writeFileSync(dest + "/" + label + ".json", JSON.stringify(summary, null, 2) + "\n");
    assert.equal(log.length, 52);
    assert.ok(
        jobs.every(
            (j) =>
                j.exact &&
                (j.ttft ?? 0) > 0 &&
                j.returned === model &&
                j.effort === "low" &&
                j.outcome === "completed" &&
                !j.error,
        ),
    );
    for (const [i, b] of summary.bills.entries()) {
        const batch = jobs.filter((j) => j.user === i);
        assert.equal(b.held + b.pending, 0);
        assert.equal(batch.length, b.requests);
        assert.equal(b.used, batch.reduce((s, { usage: v }) => s + measuredCost(v), 0) / 1e6);
    }
} finally {
    gw.close();
    db.close();
}
