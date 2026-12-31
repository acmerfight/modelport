import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openLedger } from "../../src/storage/ledger.ts";

function measure(read: () => unknown) {
    for (let i = 0; i < 10; i++) {
        read();
    }
    const values = Array.from({ length: 100 }, () => {
        const start = performance.now();
        read();
        return (performance.now() - start) * 1000;
    }).sort((a, b) => a - b);
    return { p50_us: values[49], p95_us: values[94] };
}

const directory = mkdtempSync(join(tmpdir(), "modelport-quota-"));
try {
    const file = join(directory, "fixture.sqlite");
    const ledger = await openLedger(file);
    const check = new DatabaseSync(file, { readOnly: true });
    try {
        const owner = ledger.insertMember("fixture", "fixture", false);
        const rows = 50000;
        const period = Number(ledger.startPeriod(owner, 0, 100000, 1, rows * 5).lastInsertRowid);
        ledger.transaction(() => {
            for (let i = 0; i < rows; i++) {
                const id = String(i);
                ledger.reserve(id, period, "fixture", i, null, 5, i + 100);
                if (i % 10 === 0) {
                    continue;
                }
                const state = i % 10 === 1 ? "rejected" : i % 10 === 2 ? "waived" : "settled";
                const cost = state === "settled" ? 3 : 0;
                ledger.meter(id, null, cost);
                ledger.settle(id, period, cost, state);
            }
        });
        const stored = () => ledger.balance(period).used;
        const computed = () =>
            check.prepare("SELECT COALESCE(SUM(charged),0) AS used FROM debits WHERE period=?").get(period)?.["used"];
        assert.equal(stored(), 105000);
        assert.equal(stored(), computed());
        const totals = ledger.totals(period, rows + 100);
        assert.equal(totals.pending_review, 5000);
        assert.equal(totals.pending, 5000);
        assert.equal(totals.tokens.requests, 35000);
        assert.throws(() => ledger.transaction(() => ledger.settle("3", period, 3, "settled")), {
            code: "debit_conflict",
        });
        assert.equal(stored(), computed());
        console.log(
            JSON.stringify({
                node: process.version,
                rows,
                reads: 100,
                used: stored(),
                balance: measure(stored),
                sum: measure(computed),
            }),
        );
    } finally {
        check.close();
        ledger.close();
    }
} finally {
    rmSync(directory, { recursive: true, force: true });
}
