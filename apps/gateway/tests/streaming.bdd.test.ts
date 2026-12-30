import assert from "node:assert/strict";
import { events } from "../src/contracts/events.ts";
import type { Send } from "../src/contracts/wire.ts";
import type { Report } from "../src/http/types.ts";
import { newToken, startGateway } from "../src/main.ts";
import { replies } from "../tools/support/responses.ts";
import type { TestContext } from "./support/scenario.ts";
import { lastText, required, scenario } from "./support/scenario.ts";

const model = "gpt-6.3-astra";
const delta = { type: "response.function_call_arguments.delta", delta: "abc" };
const completed = {
    type: "response.completed",
    response: {
        usage: {
            input_tokens: 600,
            output_tokens: 100,
            total_tokens: 700,
            input_tokens_details: { cached_tokens: 512 },
        },
        output: [],
    },
};
async function harness(t: TestContext, send: Send, opts = {}) {
    const token = newToken(),
        records: Report[] = [];
    const gw = await startGateway({
        models: [
            { id: model, lite: true },
            { id: "other", lite: true },
        ],
        token,
        send,
        report: (r) => records.push(r),
        ...opts,
    });
    t.after(() => gw.close());
    return {
        records,
        gw,
        token,
        post: (options = {}, headers = {}) =>
            fetch(gw.url + "/responses", {
                method: "POST",
                headers: { authorization: "Bearer " + token, ...headers },
                body: JSON.stringify({ model, stream: true, input: "test-message", ...options }),
            }),
    };
}
scenario(
    "Given a long tool call, When arguments arrive before each idle deadline, Then it completes with a single usage record",
    async (t, clock) => {
        const h = await harness(
            t,
            async function* () {
                for (let n = 0; n < 8; n++) {
                    clock.tick(25);
                    yield delta;
                }
                yield completed;
            },
            { idleMs: 100 },
        );
        const response = await h.post();
        assert.match(await response.text(), /response.completed/);
        const r = required(h.records[0]);
        assert.equal(r.outcome, "completed");
        assert.equal(r.ms, 200);
        assert.equal(r.events, 9);
        assert.deepEqual(r.usage, { input: 600, output: 100, total: 700, cached: 512 });
    },
);
scenario(
    "Given a silent provider, When the deadline expires before or after headers, Then the client sees a timeout and the bill stays pending",
    async (t, clock) => {
        const h = await harness(
            t,
            async function* (request, signal) {
                if (lastText(request.body) === "after") {
                    yield delta;
                }
                clock.tick(50);
                signal.throwIfAborted();
            },
            { idleMs: 50 },
        );
        const before = await h.post();
        assert.equal(before.status, 504);
        const id = before.headers.get("x-local-request-id");
        assert.match(replies.failure.parse(await before.json()).error.message, new RegExp(required(id)));
        const after = await h.post({ input: "after" });
        assert.equal(after.status, 200);
        const parsed = [];
        for await (const e of events(after.body)) {
            parsed.push(e);
        }
        assert.equal(required(parsed[1]).code, "upstream_idle_timeout");
        assert.deepEqual(
            h.records.map((r) => r.usageState),
            ["pending", "pending"],
        );
        assert.deepEqual(
            h.records.map(({ httpStatus, stage, error, upstreamMs }) => [httpStatus, stage, error, upstreamMs]),
            [
                [504, "upstream", "upstream_idle_timeout", 50],
                [200, "stream", "upstream_idle_timeout", 50],
            ],
        );
        assert.equal(required(h.records[1]).usage, null);
    },
);
