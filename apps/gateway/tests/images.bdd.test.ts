import assert from "node:assert/strict";
import { failure } from "../src/domain/streaming.ts";
import { startLink } from "../src/http/client-link.ts";
import type { Report } from "../src/http/types.ts";
import { newToken, startGateway } from "../src/main.ts";
import { openMonthly } from "../src/service/monthly.ts";
import { replies } from "../tools/support/responses.ts";

import type { TestContext } from "./support/scenario.ts";
import { lastText, scenario } from "./support/scenario.ts";

const model = "gpt-6.3-astra";
const img = {
    type: "image_generation_call",
    id: "ig",
    status: "completed",
    result: "/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==",
};
const tool_usage = { image_gen: { input_tokens: 117, output_tokens: 515, total_tokens: 632 } };
const usage = {
    input_tokens: 2406,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: 130,
    total_tokens: 2536,
};
async function server(t: TestContext) {
    const db = await openMonthly(":memory:");
    const a = db.issue("Amber", "Amber@example.test"),
        b = db.issue("Blue", "Blue@example.test");
    const rows: Report[] = [];
    let calls = 0;
    const gw = await startGateway({
        token: newToken(),
        monthly: db,
        models: [{ id: model, lite: true, effort: "low", input: ["text", "image"] }],
        report: (r) => rows.push(r),
        async *send(q, signal) {
            calls++;
            if (
                q.headers["x-openai-internal-codex-responses-lite"] ||
                q.body.reasoning?.context ||
                q.body.input.some((i) => i.type === "additional_tools")
            ) {
                throw failure("unsupported_value", 400);
            }
            if (lastText(q.body)?.startsWith("lookup")) {
                const first = q.body.input[0];
                if (
                    !q.body.tools?.some((t) => t.type === "web_search") ||
                    (lastText(q.body) === "lookup with function" &&
                        !q.body.tools?.some((t) => t.name === "local_read")) ||
                    first?.id ||
                    first?.tools?.some((t) => t.type === "web_search")
                ) {
                    throw failure("invalid_value", 400);
                }
                const search = { type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search" } };
                yield { type: "response.web_search_call.searching", item_id: "ws_1" };
                yield { type: "response.output_item.done", item: search };
                yield {
                    type: "response.completed",
                    response: {
                        status: "completed",
                        output: [search],
                        usage,
                        tool_usage: { web_search: { num_requests: 0 } },
                    },
                };
                return;
            }
            if (lastText(q.body) === "reject") {
                throw failure("invalid_value", 400);
            }
            yield { type: "response.image_generation_call.partial_image", partial_image_b64: "YQ==" };
            if (lastText(q.body) === "drawing") {
                if (!signal.aborted) {
                    await new Promise<void>((resolve) =>
                        signal.addEventListener("abort", () => resolve(), { once: true }),
                    );
                }
                signal.throwIfAborted();
            }
            if (lastText(q.body) === "invalid") {
                yield {
                    type: "response.completed",
                    response: { status: "completed", output: [{ ...img, result: "YQ==" }], usage, tool_usage },
                };
                return;
            }
            yield { type: "response.output_item.done", item: img };
            const status = lastText(q.body) === "truncated" ? "incomplete" : "completed";
            yield {
                type: `response.${status}`,
                response: {
                    status,
                    output: [img],
                    usage,
                    tool_usage,
                    ...(status === "incomplete" && { incomplete_details: { reason: "max_output_tokens" } }),
                },
            };
        },
    });
    const link = await startLink({ base: gw.url });
    t.after(() => {
        link.close();
        gw.close();
        db.close();
    });
    function call(path: string, data?: object, member = a, idem = "case1") {
        const headers = { authorization: `Bearer ${member.key}`, "idempotency-key": idem };
        return fetch(link.url + path, {
            headers,
            method: data ? "POST" : "GET",
            body: data instanceof FormData ? data : JSON.stringify(data),
        });
    }
    return { db, gw, a, b, call, rows, calls: () => calls };
}
scenario(
    "Given two subscribers, When they reuse the same image request key, Then each pays once and rejected images are free",
    async (t) => {
        const { db, a, b, call, calls } = await server(t);
        const run = (who: typeof a, prompt = "demo", key?: string) =>
            call("/images/generations", { model, prompt }, who, key);
        assert.equal((await run(a, "reject", "bad")).status, 400);
        assert.equal(db.info(a.id).used_points, 0);
        const responses = await Promise.all([run(a), run(a)]);
        assert.deepEqual(responses.map((x) => x.status).sort(), [200, 409]);
        assert.equal((await run(b)).status, 200);
        assert.equal(calls(), 3);
        const info = replies.plan.parse(await (await call("/usage")).json());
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

scenario(
    "Given a small plan, When an agent searches and requests a low-quality square image, Then only completed work is charged once and larger images still require a reserve",
    async (t) => {
        const { db, a, call, calls } = await server(t);
        db.setLimits("Amber", { points: 20 });
        const lookup = await call("/responses", {
            model,
            stream: true,
            input: "lookup",
            tools: [{ type: "web_search", external_web_access: true }],
        });
        assert.equal(lookup.status, 200);
        assert.match(await lookup.text(), /response.web_search_call.searching/);
        const bill = replies.plan.parse(await (await call("/usage")).json());
        assert.equal(bill.web_search.count, 1);
        assert.equal(bill.used_points, 2.4448);
        const prompt = "square";
        assert.equal((await call("/images/generations", { model, prompt }, a, "large")).status, 402);
        const low = { model, prompt, size: "1024x1024", quality: "low", output_format: "jpeg" };
        assert.equal((await call("/images/generations", low, a, "small")).status, 200);
        assert.equal((await call("/images/generations", low, a, "small")).status, 409);
        assert.equal(calls(), 2);
        assert.equal(db.info(a.id).used_points, 7.0432);
        assert.equal(db.info(a.id).reserved_points, 0);
    },
);

scenario(
    "Given an agent with a native tool block, When it requests hosted search alongside local tools, Then it gets a metered search and can keep using its own functions",
    async (t) => {
        const { call, db, a } = await server(t);
        const lookup = await call("/responses", {
            model,
            stream: true,
            reasoning: { effort: "low", context: "all_turns" },
            input: [
                {
                    type: "additional_tools",
                    role: "developer",
                    tools: [{ type: "function", name: "local_read", parameters: { type: "object" } }],
                },
                { role: "user", content: "lookup with function" },
            ],
            tools: [{ type: "web_search", external_web_access: true }],
        });
        assert.equal(lookup.status, 200);
        assert.match(await lookup.text(), /response.web_search_call.searching/);
        assert.equal(db.info(a.id).web_search.count, 1);
    },
);
scenario(
    "Given a mid-conversation change in available tools, When the caller mixes it with hosted search, Then the gateway rejects the ambiguous scope without any charge",
    async (t) => {
        const { call, db, a } = await server(t);
        const result = await call("/responses", {
            model,
            input: [
                { role: "user", content: "earlier" },
                { type: "additional_tools", role: "developer", tools: [] },
                { role: "user", content: "lookup" },
            ],
            tools: [{ type: "web_search" }],
        });
        assert.equal(result.status, 400);
        assert.equal(replies.failure.parse(await result.json()).error.code, "unsupported_tool_scope");
        assert.equal(db.info(a.id).used_points, 0);
    },
);
scenario(
    "Given a saved result, When acknowledgements race or never arrive, Then only confirmed delivery charges once",
    async (t, clock) => {
        const { db, gw, a, b } = await server(t);
        const web = "sk-web-" + "6".repeat(64);
        db.manage({ action: "link", email: "amber@example.test", web, api: true });
        const draw = (attempt: string, input = "demo") =>
            fetch(gw.url + "/internal/delivery", {
                method: "POST",
                headers: {
                    authorization: "Bearer " + web,
                    "content-type": "application/json",
                    "idempotency-key": attempt,
                    "x-modelport-attempt": attempt,
                },
                body: JSON.stringify({
                    model,
                    input,
                    tools: [{ type: "image_generation" }],
                    tool_choice: "required",
                }),
            });
        const other = "sk-web-" + "7".repeat(64);
        db.manage({ action: "link", email: "blue@example.test", web: other, api: true });
        const recover = (key: string, attempt: string) =>
            fetch(gw.url + "/internal/delivery", {
                headers: { authorization: "Bearer " + key, "x-modelport-attempt": attempt },
                signal: t.signal,
            });
        const invalid = crypto.randomUUID();
        assert.equal((await draw(invalid, "invalid")).status, 502);
        assert.equal((await recover(web, invalid)).status, 404);
        assert.equal(db.info(a.id).used_points, 0);
        const id = crypto.randomUUID();
        assert.equal((await draw(id)).status, 200);
        assert.equal((await draw(id)).status, 409);
        assert.equal(db.info(a.id).used_points, 0);
        assert.ok(db.info(a.id).reserved_points > 0);
        const acknowledge = (attempt: string, credential = web) =>
            fetch(gw.url + "/internal/delivery", {
                method: "PUT",
                headers: { authorization: "Bearer " + credential, "x-modelport-attempt": attempt },
                signal: t.signal,
            });
        assert.equal((await acknowledge(id, other)).status, 404);
        assert.equal((await acknowledge(id, a.key)).status, 403);
        for (const key of [a.key, b.key]) {
            assert.equal((await recover(key, id)).status, 403);
        }
        assert.equal((await recover(other, id)).status, 404);
        for (let i = 0; i < 2; i++) {
            const res = await recover(web, id);
            assert.equal(res.status, 200);
            assert.match(await res.text(), /image_generation_call/);
        }
        assert.equal((await recover(web, crypto.randomUUID())).status, 404);
        const receipts = await Promise.all([acknowledge(id), acknowledge(id)]);
        assert.deepEqual(
            receipts.map((r) => r.status),
            [204, 204],
        );
        assert.equal(db.info(a.id).used_points, 4.5984);
        assert.equal(db.info(a.id).image_generation.count, 1);
        assert.equal(db.info(a.id).reserved_points, 0);
        assert.equal((await recover(web, id)).status, 404);
        const drawing = crypto.randomUUID();
        const headers = { authorization: "Bearer " + web, "x-modelport-attempt": drawing };
        const stream = await fetch(gw.url + "/internal/delivery", {
            method: "POST",
            headers: { ...headers, "content-type": "application/json", "idempotency-key": drawing },
            body: JSON.stringify({
                model,
                input: "drawing",
                stream: true,
                tools: [{ type: "image_generation" }],
                tool_choice: "required",
            }),
        });
        assert.equal(stream.status, 200);
        const cancel = gw.url + "/internal/delivery";
        assert.equal(
            (await fetch(cancel, { method: "DELETE", headers: { ...headers, authorization: "Bearer " + a.key } }))
                .status,
            403,
        );
        assert.equal((await fetch(cancel, { method: "DELETE", headers })).status, 204);
        await stream.text();
        assert.equal(db.info(a.id).reserved_points, 0);
        assert.equal(db.info(a.id).pending_review, 0);
        assert.equal(db.info(a.id).used_points, 4.5984);
        assert.equal((await recover(web, drawing)).status, 404);
        const missing = crypto.randomUUID();
        assert.equal((await draw(missing, "truncated")).status, 200);
        assert.equal((await recover(web, missing)).status, 200);
        assert.equal(db.info(a.id).used_points, 4.5984);
        db.manage({ action: "disable", id: a.id, web, version: 1 });
        assert.equal((await acknowledge(missing)).status, 401);
        assert.equal((await recover(web, id)).status, 401);
        db.manage({ action: "enable", id: a.id, web, version: 2 });
        await clock.tickAsync(16 * 60_000);
        assert.equal((await acknowledge(missing)).status, 410);
        assert.equal((await acknowledge(id)).status, 204);
        assert.equal(db.info(a.id).pending, 0);
        assert.equal(db.info(a.id).reserved_points, 0);
        assert.equal((await recover(web, id)).status, 404);
        assert.equal(db.info(a.id).used_points, 4.5984);
    },
);
