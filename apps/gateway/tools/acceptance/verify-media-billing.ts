import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import type { Report } from "../../src/http/types.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { currentAccount, post } from "../../src/provider/direct.ts";
import { loadModels } from "../../src/provider/models.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import { replies } from "../support/responses.ts";

const model = "gpt-6.3-astra",
    dir = process.argv.includes("--review")
        ? process.argv.includes("--fair")
            ? "audit-results/fair"
            : "audit-results/full-review"
        : "audit-results/media-v2";
mkdirSync(dir, { recursive: true });
const db = await openMonthly(":memory:");
const member = db.issue("image", "image@example.test");
const spec = (await loadModels()).find((x) => x.id === model);
if (!spec) {
    throw Error("Requested model is unavailable");
}
const rows: Report[] = [];
let sends = 0;
const gw = await startGateway({
    token: newToken(),
    monthly: db,
    models: [{ ...spec, effort: "low" }],
    expectedAccount: currentAccount(),
    report: (r) => rows.push(r),
    async *send(q, ...args) {
        assert.equal(q.body.reasoning?.effort, "low");
        sends++;
        for await (const e of await post(q, ...args)) {
            if (e.type === "response.completed" && e.response) {
                console.log(
                    "terminal",
                    Object.keys(e.response).filter((x) => x.includes("usage")),
                    JSON.stringify(e.response.tool_usage ?? null).slice(0, 260),
                    Object.keys(e.response.usage ?? {}),
                );
            }
            if (e.item?.type === "image_generation_call" && e.type === "response.output_item.done") {
                console.log("item fields", Object.keys(e.item), e.item.usage);
            }
            yield e;
        }
    },
});
try {
    const url = gw.url + "/images/generations";
    const headers = {
        authorization: "Bearer " + member.key,
        "content-type": "application/json",
        "idempotency-key": "verify-billing-1",
    };
    const body = JSON.stringify({
        model,
        prompt: "Generate a square studio product photograph of a single yellow origami sailboat on a dark blue table, warm side light, no lettering.",
    });
    const send = () => fetch(url, { signal: AbortSignal.timeout(180000), method: "POST", body, headers });
    const r = await send();
    const bodyData = await r.json();
    if (!r.ok) {
        throw Error(r.status + " " + replies.failure.parse(bodyData).error.code);
    }
    const result = replies.image.parse(bodyData);
    const bytes = Buffer.from(result.data[0].b64_json, "base64");
    const replay = await send();
    const bill = db.info(member.id);
    const row = rows[0];
    assert.ok(row);
    console.log(r.status, replay.status, bytes.length, row.usage, bill.image_generation, bill.used_points);
    assert.equal(replay.status, 409);
    assert.equal(sends, 1);
    assert.equal(bill.image_generation.count, 1);
    assert.equal(bill.pending, 0);
    const u = row.usage;
    assert.ok(
        u && u.imageInput != null && u.imageTokens != null && u.input != null && u.cached != null && u.output != null,
    );
    assert.equal(result.usage.input_tokens, u.imageInput);
    assert.equal(result.usage.output_tokens, u.imageTokens);
    assert.equal(result.parent_usage.input_tokens, u.input);
    assert.equal(result.parent_usage.output_tokens, u.output);
    const check =
        ((u.input - u.cached) * 800 +
            u.cached * 40 +
            (u.output - (u.imageSource === "included" ? u.imageTokens : 0)) * 4000 +
            u.imageTokens * 4000 +
            u.imageInput * 800) /
        1e6;
    assert.equal(bill.used_points, check);
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    writeFileSync(dir + "/billed.png", bytes);
    writeFileSync(
        dir + "/billing.json",
        JSON.stringify(
            {
                model,
                effort: row.effort,
                prompt: JSON.parse(body).prompt,
                status: r.status,
                retry: replay.status,
                sends,
                ms: row.ms,
                usage: u,
                price: bill.used_points,
                image: bill.image_generation,
                pending: bill.pending,
            },
            null,
            2,
        ),
    );
} finally {
    gw.close();
    db.close();
}
