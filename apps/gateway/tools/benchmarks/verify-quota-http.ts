import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { unit } from "../../src/domain/pricing.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import { replies } from "../support/responses.ts";

// Identical read-only HTTP workload on two disposable ledgers. The view replaces
// just the projection, keeping authentication, usage totals and serialization.
const model = "gpt-6.3-astra";
const rows = 50000;
const now = Date.now();
const directory = mkdtempSync(join(tmpdir(), "modelport-usage-"));

async function fixture(mode: "projected" | "aggregated") {
    const file = join(directory, mode + ".sqlite");
    const db = await openMonthly(file, () => now);
    try {
        const { key } = db.issue("fixture", "fixture@example.test");
        const seed = new DatabaseSync(file);
        try {
            seed.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?)
                INSERT INTO debits(request,period,model,at_ms,state,measured,charged,input,cached,output)
                SELECT 'request-'||i,1,?,?-i,'settled',3,3,10,0,4 FROM n`).run(rows, model, now);
            seed.prepare("UPDATE periods SET used=?").run(rows * 3);
            if (mode === "aggregated") {
                seed.exec(`ALTER TABLE periods RENAME TO plan_limits;
                    CREATE VIEW periods AS SELECT id,member,starts,ends,price_fen,allowance,
                    (SELECT coalesce(sum(charged),0) FROM debits WHERE period=p.id) AS used FROM plan_limits p`);
            }
        } finally {
            seed.close();
        }
        const gateway = await startGateway({
            monthly: db,
            token: newToken(),
            models: [{ id: model, lite: true, effort: "low" }],
        });
        return {
            async read() {
                const start = performance.now();
                const res = await fetch(gateway.url + "/usage", {
                    headers: { authorization: "Bearer " + key },
                    signal: AbortSignal.timeout(10000),
                });
                assert.equal(res.status, 200);
                const usage = replies.plan.parse(await res.json());
                assert.equal(usage.used_points, (rows * 3) / unit);
                return { usage, ms: performance.now() - start };
            },
            async close() {
                await gateway.close();
                db.close();
            },
        };
    } catch (error) {
        db.close();
        throw error;
    }
}
function percentiles(samples: number[]) {
    samples.sort((a, b) => a - b);
    return {
        p50_ms: samples[Math.ceil(samples.length * 0.5) - 1],
        p95_ms: samples[Math.ceil(samples.length * 0.95) - 1],
    };
}
const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
try {
    const projected = await fixture("projected");
    fixtures.push(projected);
    const aggregated = await fixture("aggregated");
    fixtures.push(aggregated);
    const times: { projected: number[]; aggregated: number[] } = { projected: [], aggregated: [] };
    const concurrency = 4,
        rounds = 10;
    for (let i = 0; i <= rounds; i++) {
        const order = i % 2 ? [projected, aggregated] : [aggregated, projected];
        let baseline: Awaited<ReturnType<typeof projected.read>>["usage"] | undefined;
        for (const server of order) {
            const batch = await Promise.all(Array.from({ length: concurrency }, () => server.read()));
            for (const { usage, ms } of batch) {
                baseline ??= usage;
                assert.deepEqual(usage, baseline);
                if (i > 0) {
                    (server === projected ? times.projected : times.aggregated).push(ms);
                }
            }
        }
    }
    console.log(
        JSON.stringify({
            node: process.version,
            rows,
            concurrency,
            rounds,
            projected: percentiles(times.projected),
            aggregated: percentiles(times.aggregated),
        }),
    );
} finally {
    for (const server of fixtures) {
        await server.close();
    }
    rmSync(directory, { recursive: true, force: true });
}
