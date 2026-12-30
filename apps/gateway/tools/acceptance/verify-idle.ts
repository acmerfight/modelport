import assert from "node:assert/strict";
import { virtualClock } from "@modelport/testing";
import type { Report } from "../../src/http/types.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { lastText } from "../../tests/support/scenario.ts";
import { replies } from "../support/responses.ts";

const clock = virtualClock();

const token = newToken(),
    model = "gpt-6.3-astra",
    reports: Report[] = [];
const gateway = await startGateway({
    token,
    models: [{ id: model, effort: "low", levels: ["low"] }],
    report: (r) => reports.push(r),
    async *send(req, signal, touch) {
        const gap = lastText(req.body) === "silent";
        if (!gap) {
            touch();
        }
        for (let i = 0; i < 5; i++) {
            clock.tick(gap ? 24000 : 25000);
            signal.throwIfAborted();
            if (!gap) {
                touch();
            }
        }
        yield {
            type: "response.completed",
            response: {
                status: "completed",
                id: "ok",
                output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] }],
                usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            },
        };
    },
});
try {
    for (const input of ["silent", "heartbeat"]) {
        const t = clock.now;
        const r = await fetch(gateway.url + "/responses", {
            signal: AbortSignal.timeout(180000),
            method: "POST",
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            body: JSON.stringify({ model, input, stream: false }),
        });
        const result = replies.generation.parse(await r.json());
        console.log(
            JSON.stringify({ input, ms: clock.now - t, virtual: true, status: r.status, error: result.error?.code }),
        );
    }
    assert.equal(reports.find((x) => x.error)?.error, "upstream_idle_timeout");
    assert.equal(reports.filter((x) => x.outcome === "completed").length, 1);
} finally {
    gateway.close();
    clock.uninstall();
}
