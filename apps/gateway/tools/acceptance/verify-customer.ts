import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { localRequire as require } from "../../src/config/dependencies.ts";
import { startLink } from "../../src/http/client-link.ts";
import type { Report } from "../../src/http/types.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { currentAccount } from "../../src/provider/direct.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import { measuredCost } from "../support/acceptance.ts";
import { replies } from "../support/responses.ts";

// End-to-end smoke test with disposable monthly keys. Never writes credentials.

const OpenAI = require("openai").default;
const db = await openMonthly(":memory:");
const a = db.issue("customer", "customer@example.test"),
    b = db.issue("other", "other@example.test");
const rows: Report[] = [];
const gateway = await startGateway({
    token: newToken(),
    monthly: db,
    expectedAccount: currentAccount(),
    report: (r) => rows.push(r),
});
const link = await startLink({ base: gateway.url });
const options = { baseURL: link.url, apiKey: a.key };
const sdk = new OpenAI(options);
const other = new OpenAI({ ...options, apiKey: b.key });
const model = "gpt-6.3-astra",
    params = { model, reasoning: { effort: "low" } };
const usage = async () =>
    replies.plan.parse(
        await (
            await fetch(link.url + "/usage", {
                signal: AbortSignal.timeout(10000),
                headers: { authorization: "Bearer " + a.key },
            })
        ).json(),
    );
try {
    const models = (await sdk.models.list()).data.map((m: { id: string }) => m.id);
    assert.ok(models.includes(model));
    assert.deepEqual(models.sort(), gateway.models.map((m: { id: string }) => m.id).sort());
    assert.equal((await usage()).remaining_points, 1000);
    const mark = randomBytes(6).toString("hex");
    const instructions =
        "Preserve the customer reference. Return exactly what the user asks for.\n" +
        "Reference material for caching. ".repeat(300);
    const r = await sdk.responses.create({
        ...params,
        instructions,
        store: true,
        input: "Remember my customer reference " + mark + ". Reply only OK.",
    });
    assert.equal(r.output_text.trim(), "OK");
    const recall = {
        ...params,
        instructions,
        previous_response_id: r.id,
        input: "Give only the customer reference.",
    };
    await assert.rejects(
        other.responses.create(recall),
        (e) =>
            e instanceof Error &&
            "status" in e &&
            "code" in e &&
            e.status === 400 &&
            e.code === "previous_response_not_found",
    );
    const answer = await sdk.responses.create(recall);
    assert.equal(answer.output_text.trim(), mark);
    const chat = {
        model,
        reasoning_effort: "low",
        messages: [
            { role: "system", content: instructions },
            { role: "user", content: "Say only YES." },
        ],
    };
    for (let i = 0; i < 2; i++) {
        const reply = await sdk.chat.completions.create(chat);
        assert.equal(reply.choices[0].message.content.trim(), "YES");
    }
    const bill = await usage(),
        completed = rows.filter((x) => x.outcome === "completed");
    assert.equal(completed.length, 4);
    assert.ok(completed.every((x) => x.effort === "low" && x.model === model && x.member === a.id));
    assert.ok(completed[2] && completed[3]);
    assert.equal(completed[2].session, completed[3].session);
    assert.ok(completed[2].autoCache && completed[3].autoCache);
    assert.equal(bill.pending, 0);
    assert.equal(bill.tokens.requests, 4);
    assert.equal(bill.used_points, completed.reduce((n, { usage: u }) => n + measuredCost(u), 0) / 1e6);
    assert.equal(db.info(b.id).used_points, 0);
    db.revoke("customer");
    await assert.rejects(
        sdk.models.list(),
        (e) => e instanceof Error && "status" in e && "code" in e && e.status === 401,
    );
    const result = {
        models,
        cross_member_history: 400,
        revoked_key: 401,
        other_member_points: 0,
        requests: bill.tokens.requests,
        points: bill.used_points,
        pending: bill.pending,
        usage: completed.map(({ endpoint, affinity, usage }) => ({
            endpoint,
            affinity,
            input: usage?.input,
            cached: usage?.cached,
            output: usage?.output,
        })),
    };
    mkdirSync(process.argv.includes("--fair") ? "audit-results/fair" : "audit-results/full-review", {
        recursive: true,
    });
    writeFileSync(
        process.argv.includes("--fair")
            ? "audit-results/fair/customer.json"
            : "audit-results/full-review/customer.json",
        JSON.stringify(result, null, 2) + "\n",
    );
    console.log(result);
} finally {
    link.close();
    gateway.close();
    db.close();
}
