import assert from "node:assert/strict";
import { events } from "../../src/contracts/events.ts";
import { newToken, startGateway } from "../../src/main.ts";

// One real streaming tool call. Nothing returned by the model is executed.

const token = newToken();
const gateway = await startGateway({ token, report: console.log });
const start = Date.now();
try {
    const count = Number(process.argv[2] ?? 2200);
    assert.ok(Number.isInteger(count) && count >= 1 && count <= 5000);
    const response = await fetch(gateway.url + "/responses", {
        signal: AbortSignal.timeout(600000),
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({
            model: "gpt-6.3-astra",
            stream: true,
            reasoning: { effort: "low" },
            input:
                "Use the submit_series function exactly once. For the codes field produce a single space-separated string of every 5-digit decimal number from 10001 to " +
                (10000 + count) +
                " inclusive in order, one space between numbers. Do not abbreviate. No other output.",
            tools: [
                {
                    type: "function",
                    name: "submit_series",
                    description: "Validate the full literal series",
                    parameters: {
                        type: "object",
                        properties: { codes: { type: "string" } },
                        required: ["codes"],
                        additionalProperties: false,
                    },
                    strict: true,
                },
            ],
            tool_choice: "required",
        }),
    });
    assert.equal(response.status, 200);
    let next = 15000,
        done = false,
        fragments = 0;
    for await (const e of events(response.body)) {
        if (e.type === "error") {
            throw Error(e.code);
        }
        if (e.type === "response.function_call_arguments.delta") {
            fragments++;
        }
        if (Date.now() - start >= next) {
            console.log("elapsed", Date.now() - start, "ms fragments", fragments);
            next += 15000;
        }
        if (e.type === "response.completed") {
            const tool = e.response?.output.find((i) => i.type === "function_call");
            assert.equal(tool?.name, "submit_series");
            const values = JSON.parse(tool.arguments ?? "")
                .codes.trim()
                .split(/\s+/);
            assert.equal(values.length, count);
            assert.ok(
                values.every((v: string, i: number) => v === String(10001 + i)),
                "sequence mismatch",
            );
            console.log("received", values.length, "values, exact sequence", true);
            done = true;
        }
    }
    assert.ok(done && fragments > 0);
    assert.ok(Date.now() - start > 120000, "Completed under 120s, need a longer sample");
    console.log("PASS tool stream exceeded 120s and completed", Date.now() - start);
} finally {
    gateway.close();
}
