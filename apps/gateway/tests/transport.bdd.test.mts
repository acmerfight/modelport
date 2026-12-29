import assert from "node:assert/strict";
import { zstdCompressSync } from "node:zlib";
import type { Send, Upstream } from "../src/contracts/wire.mts";
import { newToken, startGateway } from "../src/gateway.mts";
import type { Report } from "../src/http/server.mts";
import type { TestContext } from "./support/scenario.mts";
import { required, scenario } from "./support/scenario.mts";

const model = "gpt-6.3-astra";
const done = { type: "response.completed", response: { status: "completed", output: [] } };
async function harness(t: TestContext, config: { send?: Send; idleMs?: number; progressMs?: number } = {}) {
    const token = newToken(),
        requests: Upstream[] = [],
        rows: Report[] = [];
    const gw = await startGateway({
        token,
        models: [{ id: model, input: ["text", "image"], lite: true, levels: ["low", "ultra"], effort: "low" }],
        report: (r) => rows.push(r),
        async *send(req) {
            requests.push(req);
            yield done;
        },
        ...config,
    });
    t.after(() => gw.close());
    const call = (opts = {}, headers: Record<string, string> = {}) => {
        const raw = JSON.stringify({ model, input: "hello", stream: true, ...opts });
        return fetch(gw.url + "/responses", {
            method: "POST",
            headers: { authorization: "Bearer " + token, ...headers },
            body: headers["content-encoding"] === "zstd" ? zstdCompressSync(raw) : raw,
        });
    };
    return { requests, rows, call };
}
scenario(
    "Given native Codex tool history, When the client submits a compressed request, Then tool and image blocks reach the provider intact",
    async (t) => {
        const h = await harness(t);
        const input = [
            {
                type: "additional_tools",
                role: "developer",
                tools: [{ type: "namespace", name: "local", tools: [{ type: "function", name: "read" }] }],
            },
            {
                type: "message",
                role: "user",
                content: [{ type: "input_image", image_url: "data:image/png;base64,AA==" }],
            },
            { type: "function_call", name: "read", call_id: "f", arguments: "{}" },
            { type: "function_call_output", call_id: "f", output: "test" },
        ];
        const r = await h.call({ input, reasoning: { effort: "ultra" } }, { "content-encoding": "zstd" });
        assert.equal(r.status, 200);
        assert.deepEqual(required(h.requests[0]).body.input, input);
        assert.equal(required(h.rows[0]).client, "codex");
        assert.equal(required(h.rows[0]).effort, "ultra");
        assert.equal(required(h.rows[0]).toolResults, 1);
        assert.equal(r.headers.get("x-request-id"), required(h.rows[0]).id);
        assert.equal(JSON.parse(required(h.requests[0]).headers["x-codex-turn-metadata"]).sandbox, undefined);
    },
);
scenario(
    "Given an upstream heartbeat, When no content progresses, Then the client receives a progress timeout",
    async (t, clock) => {
        const h = await harness(t, {
            idleMs: 150,
            progressMs: 210,
            async *send(_req, signal, touch) {
                for (let i = 0; i < 30; i++) {
                    clock.tick(20);
                    signal.throwIfAborted();
                    touch();
                }
                yield done;
            },
        });
        assert.equal((await h.call()).status, 504);
        assert.equal(required(h.rows[0]).error, "upstream_no_progress");
    },
);
