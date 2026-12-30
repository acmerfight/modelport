import assert from "node:assert/strict";
import type { Item, Send, Upstream } from "../src/contracts/wire.ts";
import type { Report } from "../src/http/types.ts";
import { newToken, startGateway } from "../src/main.ts";
import { replies } from "../tools/support/responses.ts";
import type { TestContext } from "./support/scenario.ts";
import { scenario } from "./support/scenario.ts";

const model = "gpt-6.3-astra";
const messages = [{ role: "user", content: "Hello" }];
const base = { model, messages, reasoning_effort: "low" };
const usage = {
    input_tokens: 10,
    output_tokens: 4,
    total_tokens: 14,
    input_tokens_details: { cached_tokens: 5 },
    output_tokens_details: { reasoning_tokens: 2 },
};
const text = { type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] };
function done(output: Item[] = [text], id = "resp_1") {
    return { type: "response.completed", response: { id, status: "completed", output, usage } };
}
const fn = (id: string, args = "") => ({
    type: "function_call",
    id: "fc_" + id,
    call_id: id,
    name: "lookup",
    arguments: args,
});
async function fixture(
    t: TestContext,
    stream: Send = async function* () {
        yield done();
    },
) {
    const seen: Upstream[] = [],
        token = newToken(),
        rows: Report[] = [];
    const gw = await startGateway({
        token,
        report: (r) => rows.push(r),
        models: [
            { id: model, levels: ["low"], lite: true, input: ["text", "image"] },
            { id: "other", lite: true },
        ],
        send(req, ...args) {
            seen.push(req);
            return stream(req, ...args);
        },
    });
    t.after(() => gw.close());
    const send = (path: string, body?: unknown, opts: RequestInit = {}) =>
        fetch(gw.url + path, {
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            method: body ? "POST" : "GET",
            body: body ? JSON.stringify(body) : null,
            ...opts,
        });
    return {
        seen,
        rows,
        send,
        chat: (input = {}) => send("/chat/completions", { ...base, ...input }),
        respond: (b: object) => send("/responses", { model, input: "Hello", ...b }),
    };
}

scenario(
    "Given a protected API, When a client sends unauthorized or malformed requests, Then errors include a code and request ID",
    async (t) => {
        const { send, seen } = await fixture(t);
        assert.deepEqual(await (await send("/models/" + model)).json(), {
            id: model,
            created: 0,
            owned_by: "local",
            object: "model",
        });
        for (const [path, opts, status] of [
            ["/models", { headers: {} }, 401],
            ["/models/unknown", {}, 404],
            ["/responses", {}, 405],
            ["/missing", {}, 404],
            ["/chat/completions", { method: "POST", body: "{" }, 400],
        ] as const) {
            const r = await send(path, null, opts);
            assert.equal(r.status, status);
            if (status === 405) {
                assert.equal(r.headers.get("allow"), "POST");
            }
            const { error } = replies.failure.parse(await r.json());
            assert.deepEqual(Object.keys(error).sort(), ["code", "message", "param", "type"]);
            const requestId = r.headers.get("x-request-id");
            assert.ok(requestId && error.message.includes(requestId));
        }
        assert.equal(seen.length, 0);
    },
);
scenario(
    "Given an unsupported option or invalid tool history, When the client submits it, Then the gateway rejects it before inference",
    async (t) => {
        const { chat, respond, seen } = await fixture(t);
        for (const [params, field] of [
            [{ n: 2 }, "n"],
            [{ temperature: 0 }, "temperature"],
            [{ top_p: 1 }, "top_p"],
            [{ stop: "x" }, "stop"],
            [{ stream_options: { include_usage: true } }, "stream_options"],
            [{ max_completion_tokens: 1, max_tokens: 1 }, "max_tokens"],
            [{ reasoning_effort: "bad" }, "reasoning_effort"],
            [{ typo: true }, "typo"],
            [{ messages: [{ role: "tool", tool_call_id: "x", content: "bad" }] }, "messages[0].tool_call_id"],
            [{ tools: [{ type: "function", function: { name: "?" } }] }, "tools[0].function.name"],
            [
                {
                    messages: [
                        {
                            role: "user",
                            content: [{ type: "image_url", image_url: { url: "http://example.invalid" } }],
                        },
                    ],
                },
                "messages[0].content[0].image_url",
            ],
        ] as const) {
            const r = await chat(params);
            assert.equal(r.status, 400, field);
            assert.equal(replies.failure.parse(await r.json()).error.param, field);
        }
        for (const bad of [
            { reasoning: 42 },
            { text: [] },
            { parallel_tool_calls: 1 },
            { store: 1 },
            { store: "true" },
            { max_output_tokens: -1 },
            { background: true },
            { prompt_cache_key: 1 },
        ] as const) {
            assert.equal((await respond(bad)).status, 400);
        }
        assert.equal(seen.length, 0);
    },
);
scenario(
    "Given streamed parallel calls, When Chat finishes, Then reasoning stays private and usage appears once",
    async (t) => {
        const { chat } = await fixture(t, async function* () {
            yield { type: "response.created" };
            yield { type: "response.reasoning_text.delta", delta: "private" };
            for (const i of [1, 2]) {
                yield { type: "response.output_item.added", output_index: i, item: fn(String(i)) };
            }
            for (const i of [2, 1, 2, 1]) {
                yield { type: "response.function_call_arguments.delta", output_index: i, delta: String(i) };
            }
            for (const i of [1, 2]) {
                yield {
                    type: "response.function_call_arguments.done",
                    output_index: i,
                    arguments: String(i).repeat(2),
                };
            }
            yield done([{ type: "reasoning" }, fn("1", "11"), fn("2", "22")]);
        });
        const raw = await (await chat({ stream: true, stream_options: { include_usage: true } })).text();
        assert.doesNotMatch(raw, /private|event:/);
        assert.ok(raw.endsWith("data: [DONE]\n\n"));
        const chunks = raw
            .trim()
            .split("\n\n")
            .slice(0, -1)
            .map((l) => JSON.parse(l.slice(6)));
        assert.equal(new Set(chunks.map((c) => c.id)).size, 1);
        assert.ok(chunks.every((c) => c.object === "chat.completion.chunk"));
        assert.equal(chunks[0].choices[0].delta.role, "assistant");
        const calls = chunks.flatMap((c) => c.choices[0]?.delta.tool_calls ?? []);
        for (const i of [0, 1]) {
            assert.equal(
                calls
                    .filter((c) => c.index === i)
                    .map((c) => c.function.arguments)
                    .join(""),
                String(i + 1).repeat(2),
            );
        }
        assert.equal(chunks.at(-2).choices[0].finish_reason, "tool_calls");
        assert.ok(chunks.slice(0, -1).every((c) => c.usage === null));
        assert.deepEqual(chunks.at(-1).choices, []);
        assert.equal(chunks.at(-1).usage.total_tokens, 14);
    },
);
