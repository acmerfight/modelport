import assert from "node:assert/strict";
import { startLink } from "../src/client-link.mjs";
import { newToken, startGateway } from "../src/gateway.mjs";
import { openMonthly } from "../src/monthly.mjs";
import { failure } from "../src/streaming.mjs";
import { scenario } from "./support/scenario.mjs";

const model = "gpt-6.3-astra";
const img = { type: "image_generation_call", id: "ig", status: "completed", result: "YQ==" };
const tool_usage = { image_gen: { input_tokens: 117, output_tokens: 515, total_tokens: 632 } };
const usage = {
    input_tokens: 2406,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: 130,
    total_tokens: 2536,
};
async function server(t) {
    const db = await openMonthly(":memory:");
    const a = db.issue("Amber"),
        b = db.issue("Blue");
    const rows = [];
    let calls = 0;
    const gw = await startGateway({
        token: newToken(),
        monthly: db,
        models: [{ id: model, lite: true, effort: "low", input: ["text", "image"] }],
        report: (r) => rows.push(r),
        async *send(q) {
            calls++;
            if (q.body.input.at(-1).content[0].text === "reject") {
                throw failure("invalid_value", 400);
            }
            yield { type: "response.image_generation_call.partial_image", partial_image_b64: "YQ==" };
            yield { type: "response.output_item.done", item: img };
            const status = q.body.input.at(-1).content[0].text === "truncated" ? "incomplete" : "completed";
            yield { type: "response." + status, response: { status, output: [img], usage, tool_usage } };
        },
    });
    const link = await startLink({ base: gw.url });
    t.after(() => {
        link.close();
        gw.close();
        db.close();
    });
    function call(path, data, member = a, idem = "case1") {
        const headers = { authorization: "Bearer " + member.key, "idempotency-key": idem };
        return fetch(link.url + path, {
            headers,
            method: data ? "POST" : "GET",
            body: data instanceof FormData ? data : JSON.stringify(data),
        });
    }
    return { db, a, b, call, rows, calls: () => calls };
}
scenario(
    "Given two subscribers, When they reuse the same image request key, Then each pays once and rejected images are free",
    async (t) => {
        const { db, a, b, call, calls } = await server(t);
        const run = (who, prompt = "demo", key) => call("/images/generations", { model, prompt }, who, key);
        assert.equal((await run(a, "reject", "bad")).status, 400);
        assert.equal(db.info(a.id).used_points, 0);
        const responses = await Promise.all([run(a), run(a)]);
        assert.deepEqual(responses.map((x) => x.status).sort(), [200, 409]);
        assert.equal((await run(b)).status, 200);
        assert.equal(calls(), 3);
        const info = await (await call("/usage")).json();
        assert.equal(info.used_points, 4.5984);
        assert.equal(info.image_generation.measured_points, 2.1536);
        assert.equal(info.pending, 0);
    },
);
scenario(
    "Given image previews and a final image, When the stream finishes, Then the subscriber pays for one image",
    async (t) => {
        const { db, a, call } = await server(t);
        const r = await call("/responses", {
            stream: true,
            model,
            input: "demo",
            tools: [{ type: "image_generation" }],
        });
        assert.match(await r.text(), /response.completed/);
        const bill = db.info(a.id);
        assert.equal(bill.image_generation.count, 1);
        assert.equal(bill.used_points, 4.5984);
    },
);
