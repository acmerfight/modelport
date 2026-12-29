import assert from "node:assert/strict";
import type { Item, ProviderEvent, Upstream } from "../src/contracts/wire.mts";
import { localRequire as require } from "../src/dependencies.mts";
import { newToken, startGateway } from "../src/gateway.mts";
import type { Report } from "../src/http/server.mts";
import type { TestContext } from "./support/scenario.mts";
import { required, scenario } from "./support/scenario.mts";

const model = "gpt-6.3-astra";
const detail = {
    input_tokens: 1000,
    output_tokens: 30,
    input_tokens_details: {
        cached_tokens: 600,
        cache_write_tokens: 250,
        cache_write_tokens_details: { ttl_30m_tokens: 200, ttl_12h_tokens: 50 },
    },
    output_tokens_details: { reasoning_tokens: 10 },
};
const item = { type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] };
const completed = (output: Item[], id: string) => ({
    type: "response.completed",
    response: { id, usage: detail, status: "completed", output },
});
async function fixture(t: TestContext, send?: (req: Upstream) => AsyncIterable<ProviderEvent>) {
    const seen: Upstream[] = [],
        rows: Report[] = [],
        token = newToken();
    const gw = await startGateway({
        token,
        sockets: true,
        models: [
            { id: model, levels: ["low"], lite: true, effort: "low" },
            { id: "other", sampling: { temperature: true } },
        ],
        report: (r) => rows.push(r),
        async *send(req) {
            seen.push(req);
            if (send) {
                yield* send(req);
            } else {
                yield completed([item], "resp_" + seen.length);
            }
        },
    });
    t.after(() => gw.close());
    const call = (body = {}, headers = {}, endpoint = "/responses") =>
        fetch(gw.url + endpoint, {
            method: "POST",
            headers: { authorization: "Bearer " + token, "content-type": "application/json", ...headers },
            body: JSON.stringify({ model, ...body }),
        });
    return { gw, seen, rows, call, token };
}
scenario(
    "Given no explicit session ID, When a conversation continues, Then the cache partition stays stable without sharing threads or messages",
    async (t) => {
        const { call, seen, rows } = await fixture(t);
        const instructions = "Reusable instructions";
        for (const input of ["secret-a", "secret-b"]) {
            const res = await call({ instructions, input });
            assert.equal(res.headers.get("x-local-cache-source"), "auto_instructions");
        }
        const [a, b] = seen;
        assert.ok(a && b);
        assert.equal(a.headers["session-id"], b.headers["session-id"]);
        assert.equal(a.body.prompt_cache_key, b.body.prompt_cache_key);
        assert.notEqual(a.headers["thread-id"], b.headers["thread-id"]);
        assert.equal(a.body.client_metadata.thread_id, a.headers["thread-id"]);
        assert.equal(a.body.client_metadata.session_id, a.headers["session-id"]);
        assert.deepEqual(a.body.input.slice(0, 2), b.body.input.slice(0, 2));
        assert.ok(!JSON.stringify(b).includes("secret-a"));
        assert.doesNotMatch(JSON.stringify(rows), /Reusable|secret-/);
        await call({ instructions, input: "a" }, { "x-local-auto-cache": "off" });
        assert.equal(required(rows.at(-1)).affinity, "independent");
    },
);
scenario(
    "Given the Messages SDK, When a streamed tool call returns a result, Then the client sees one call and accurate cache accounting",
    async (t) => {
        const { gw, token, seen } = await fixture(t, async function* (req) {
            if (req.body.input.at(-1)?.type === "function_call_output") {
                yield completed([item], "resp2");
                return;
            }
            const fn = { type: "function_call", name: "read", call_id: "c1", arguments: "{}" };
            yield { type: "response.output_item.added", output_index: 0, item: { ...fn, arguments: "" } };
            yield { type: "response.function_call_arguments.delta", output_index: 0, delta: "{}" };
            yield completed([fn], "resp1");
        });
        const SDK = require("@anthropic-ai/sdk").default;
        const sdk = new SDK({ baseURL: gw.url.slice(0, -3), apiKey: token, maxRetries: 0 });
        const payload = {
            model,
            max_tokens: 60,
            messages: [{ role: "user", content: "read" }],
            tools: [{ name: "read", input_schema: { type: "object", properties: {} } }],
        };
        const r = await sdk.messages.stream(payload).finalMessage();
        assert.equal(r.stop_reason, "tool_use");
        assert.deepEqual(r.content, [{ type: "tool_use", id: "c1", name: "read", input: {} }]);
        const next = await sdk.messages.create({
            ...payload,
            messages: [
                ...payload.messages,
                { role: "assistant", content: r.content },
                { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "value" }] },
            ],
        });
        assert.equal(next.content[0].text, "OK");
        assert.equal(next.usage.input_tokens, 150);
        assert.equal(next.usage.cache_read_input_tokens, 600);
        assert.equal(required(seen[1]).body.input.at(-1)?.call_id, "c1");
    },
);
