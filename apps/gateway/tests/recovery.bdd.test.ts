import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { portOf } from "../src/contracts/network.ts";
import { startLink } from "../src/http/client-link.ts";
import type { Report } from "../src/http/types.ts";
import { newToken, startGateway } from "../src/main.ts";
import { openMonthly } from "../src/service/monthly.ts";
import type { TestContext } from "./support/scenario.ts";
import { scenario } from "./support/scenario.ts";

const model = "gpt-6.3-astra";
async function fixture(t: TestContext, paused = false) {
    const gate = Promise.withResolvers<void>(),
        finished = Promise.withResolvers<void>();
    const db = await openMonthly(":memory:");
    const a = db.issue("one", "one@example.test"),
        b = db.issue("two", "two@example.test");
    let count = 0;
    const reports: Report[] = [];
    const gw = await startGateway({
        token: newToken(),
        monthly: db,
        models: [{ id: model, lite: true, effort: "low" }],
        report: (r) => {
            reports.push(r);
            finished.resolve();
        },
        async *send(_req, signal) {
            count++;
            yield { type: "response.output_text.delta", delta: "甲🙂乙" };
            if (paused) {
                signal.throwIfAborted();
                signal.addEventListener("abort", () => gate.reject(signal.reason), { once: true });
                await gate.promise;
            }
            yield { type: "response.function_call_arguments.delta", delta: '{"n":1}' };
            yield {
                type: "response.completed",
                response: {
                    status: "completed",
                    id: "resp-1",
                    output: [],
                    usage: {
                        input_tokens: 10,
                        input_tokens_details: { cached_tokens: 0 },
                        output_tokens: 5,
                        total_tokens: 15,
                    },
                },
            };
        },
    });
    t.after(() => {
        gw.close();
        db.close();
    });
    const headers = (who = a) => ({ authorization: "Bearer " + who.key });
    const run = (url = gw.url, who = a, extra = {}) =>
        fetch(url + "/responses", {
            method: "POST",
            headers: { ...headers(who), ...extra },
            body: JSON.stringify({ input: "hi", model, stream: true }),
        });
    const get = (id: string, offset = 0, who = a, method = "GET") =>
        fetch(gw.url + "/streams/" + id, {
            method,
            headers: { ...headers(who), "x-local-stream-offset": String(offset) },
        });
    return { finish: gate.resolve, reported: finished.promise, gw, db, a, b, run, get, reports, count: () => count };
}
scenario(
    "Given a live response, When a reader replays a byte range, Then only the original identity can resume without a second charge",
    async (t) => {
        const { run, get, b, count, db, a, reports, finish } = await fixture(t, true);
        const r = await run(undefined, a, { "x-local-recovery": "v1" });
        const id = r.headers.get("x-local-stream-id");
        assert.ok(id);
        assert.match(id, /^[a-f0-9]{40}$/);
        assert.equal((await get(id, 0, b)).status, 404);
        assert.equal((await get(id, 0, b, "DELETE")).status, 404);
        assert.equal((await get(id, -1)).status, 400);
        assert.equal((await get(id)).status, 409);
        finish();
        const bytes = Buffer.from(await r.arrayBuffer());
        const cut = bytes.indexOf("🙂") + 1;
        const part = await get(id, cut);
        assert.equal(part.status, 200);
        assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(cut));
        assert.equal((await get(id, bytes.length + 1)).status, 416);
        assert.equal(count(), 1);
        assert.equal(reports.length, 1);
        assert.equal(db.info(a.id).used_points, 0.028);
        assert.equal(db.info(b.id).used_points, 0);
        assert.equal((await get(id, 0, a, "DELETE")).status, 204);
        assert.equal((await get(id, 0)).status, 404);
    },
);
scenario(
    "Given a TCP break inside a UTF-8 character, When the local client resumes, Then text and tool arguments arrive exactly once",
    async (t, clock) => {
        const { gw, run, count, reports, finish } = await fixture(t, true);
        const methods: (string | undefined)[] = [],
            delivered: { type: string }[] = [];
        const proxy = createServer((req, res) => {
            methods.push(req.method);
            if (req.method === "GET") {
                finish();
            }
            const call = request(
                new URL(req.url ?? "", gw.url),
                { headers: { ...req.headers, host: new URL(gw.url).host }, method: req.method },
                (up) => {
                    res.writeHead(up.statusCode ?? 502, up.headers);
                    if (req.method === "POST") {
                        up.once("data", (b) => {
                            const n = b.indexOf("🙂") + 1;
                            res.write(b.subarray(0, n), () => {
                                res.destroy();
                                up.destroy();
                            });
                        });
                    } else {
                        up.pipe(res);
                    }
                },
            );
            call.on("error", () => res.destroy());
            req.pipe(call);
        });
        proxy.listen(0, "127.0.0.1");
        await once(proxy, "listening");
        t.after(() => {
            proxy.close();
            proxy.closeAllConnections();
        });
        const link = await startLink({
            base: "http://127.0.0.1:" + portOf(proxy) + "/v1",
            wait: async (ms, _, { signal }) => {
                signal.throwIfAborted();
                await clock.tickAsync(ms ?? 0);
            },
            onEvent: (x) => delivered.push(x),
        });
        t.after(() => link.close());
        const text = await (await run(link.url)).text();
        assert.equal(text.split("甲🙂乙").length, 2);
        assert.equal(text.split("data: [DONE]").length, 2);
        assert.equal(text.split("event: response.function_call_arguments.delta").length, 2);
        assert.deepEqual(methods, ["POST", "GET"]);
        assert.equal(count(), 1);
        assert.equal(reports.length, 1);
        assert.equal(delivered.filter((x) => x.type === "resumed").length, 1);
    },
);
scenario(
    "Given a running response, When the downstream reader cancels, Then generation stops without a resume",
    async (t) => {
        const { gw, run, reports, count, reported } = await fixture(t, true);
        const events: { type: string }[] = [];
        const link = await startLink({ base: gw.url, onEvent: (e) => events.push(e) });
        t.after(() => link.close());
        const response = await run(link.url);
        assert.ok(response.body);
        const reader = response.body.getReader();
        const { value } = await reader.read();
        assert.ok(value && value.length > 0);
        await reader.cancel();
        await reported;
        assert.equal(reports[0]?.outcome, "cancelled");
        assert.equal(count(), 1);
        assert.equal(events.filter((x) => x.type === "resumed").length, 0);
    },
);
