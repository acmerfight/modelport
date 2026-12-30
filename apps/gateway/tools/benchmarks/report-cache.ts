import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { microPoints } from "../../src/domain/pricing.ts";

// Offline. Reconcile each paired benchmark row against the independent gateway log.

const raw = (name: string) => new URL("../../.local/" + name, import.meta.url);
const log = new Map();
for (const name of ["requests.jsonl.1", "requests.jsonl"]) {
    if (!existsSync(raw(name))) {
        continue;
    }
    for (const line of readFileSync(raw(name), "utf8").trim().split("\n").filter(Boolean)) {
        const row = JSON.parse(line);
        log.set(row.id, row);
    }
}
const columns = [
    "phase",
    "group",
    "round",
    "stream",
    "model",
    "effort",
    "status",
    "outcome",
    "ok",
    "source",
    "input",
    "cached",
    "written",
    "output",
    "ms",
    "firstTextMs",
    "points",
];
const csv = [columns.join(",")];
const seen = new Set();
const signatures: unknown[][] = [];
for (const phase of ["before", "after"]) {
    const { rows } = JSON.parse(readFileSync(raw("pair-" + phase + ".json"), "utf8"));
    assert.equal(rows.length, 50);
    const sums = { input: 0, cached: 0, output: 0, hits: 0, points: 0 };
    for (const [index, r] of rows.entries()) {
        assert.equal(r.phase, phase);
        assert.ok(!seen.has(r.request));
        seen.add(r.request);
        const l = log.get(r.request);
        assert.ok(l, "No log match at index " + index);
        assert.equal(l.model, "gpt-6.3-astra");
        assert.equal(l.effort, "low");
        assert.equal(l.outcome, "completed");
        assert.ok(r.ok && r.status === 200);
        for (const key of ["input", "cached", "output"] as const) {
            assert.equal(l.usage[key], r[key]);
            sums[key] += r[key];
        }
        if (l.usage.written != null) {
            assert.equal(l.usage.written, r.written);
        }
        const signature = [r.group, r.round, r.stream, r.input];
        if (phase === "before") {
            signatures.push(signature);
        } else {
            assert.deepEqual(signature, signatures[index]);
        }
        const points = microPoints(l.model, l.usage);
        assert.ok(points !== null && Number.isSafeInteger(points));
        sums.points += points;
        sums.hits += Number(r.cached > 0);
        const row = {
            ...r,
            model: l.model,
            effort: l.effort,
            outcome: l.outcome,
            source: l.affinity,
            points: points / 1e6,
        };
        csv.push(
            columns
                .map((k) => {
                    const value = String(row[k] ?? "");
                    assert.match(value, /^(?:[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/);
                    return value;
                })
                .join(","),
        );
    }
    console.log(phase, { ...sums, points: sums.points / 1e6, rate: sums.cached / sums.input });
}
mkdirSync(new URL("../../audit-results/", import.meta.url), { recursive: true });
writeFileSync(
    new URL("../../audit-results/cache-before-after.csv", import.meta.url),
    "\uFEFF" + csv.join("\r\n") + "\r\n",
);
