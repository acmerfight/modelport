// Real, opt-in integration smoke test. Never print prompts, tokens or responses.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { localRequire as require } from "../src/dependencies.mjs";
import { currentAccount } from "../src/direct.mjs";
import { newToken, startGateway } from "../src/gateway.mjs";
import { sharedGateway } from "../src/shared.mjs";

const OpenAI = require("openai").default;
const temp = process.argv.includes("--temporary");
const token = temp ? newToken() : null;
const g = temp
    ? await startGateway({
          token,
          expectedAccount: currentAccount(),
          report: (r) => console.log(r.endpoint, r.outcome, r.error ?? "", r.effort ?? "", r.usage?.total ?? ""),
      })
    : await sharedGateway();
const sdk = new OpenAI({ baseURL: g.url, apiKey: token ?? g.token, maxRetries: 0, timeout: 90000 });
const model = "gpt-6.3-astra";
const chat = { model, reasoning_effort: "low" };
const resp = { model, reasoning: { effort: "low" } };
const ticket = randomBytes(4).toString("hex");
const user = (content) => ({ role: "user", content });
const tests = {
    async models() {
        assert.equal((await sdk.models.retrieve(model)).id, model);
        assert.ok((await sdk.models.list()).data.some((x) => x.id === model));
    },
    async json() {
        const r = await sdk.chat.completions.create({
            ...chat,
            messages: [user("Return field n with value 42 as JSON.")],
            max_completion_tokens: 512,
            response_format: {
                type: "json_schema",
                json_schema: {
                    name: "num",
                    strict: true,
                    schema: {
                        type: "object",
                        properties: { n: { type: "integer" } },
                        required: ["n"],
                        additionalProperties: false,
                    },
                },
            },
        });
        assert.equal(JSON.parse(r.choices[0].message.content).n, 42);
        assert.equal(r.choices[0].finish_reason, "stop");
        assert.ok(r.usage.total_tokens > 0);
    },
    async stream() {
        const chunks = [];
        for await (const c of await sdk.chat.completions.create({
            ...chat,
            messages: [user("Repeat only " + ticket)],
            stream: true,
            stream_options: { include_usage: true },
        })) {
            chunks.push(c);
        }
        assert.equal(
            chunks
                .map((c) => c.choices[0]?.delta.content ?? "")
                .join("")
                .trim(),
            ticket,
        );
        assert.equal(chunks.at(-2).choices[0].finish_reason, "stop");
        assert.equal(chunks.at(-1).choices.length, 0);
        assert.ok(chunks.at(-1).usage.total_tokens > 0);
    },
    async tool() {
        const messages = [user("Call read_ticket with slot 3, then output only its return value.")];
        const tools = [
            {
                type: "function",
                function: {
                    name: "read_ticket",
                    parameters: {
                        type: "object",
                        properties: { slot: { type: "integer" } },
                        required: ["slot"],
                        additionalProperties: false,
                    },
                    strict: true,
                },
            },
        ];
        const stream = sdk.chat.completions.stream({
            ...chat,
            messages,
            tools,
            tool_choice: { type: "function", function: { name: "read_ticket" } },
        });
        const r = await stream.finalChatCompletion();
        assert.equal(r.choices[0].finish_reason, "tool_calls");
        const m = r.choices[0].message;
        const call = m.tool_calls[0];
        assert.equal(call.function.name, "read_ticket");
        assert.equal(JSON.parse(call.function.arguments).slot, 3);
        const result = await sdk.chat.completions.create({
            ...chat,
            tools,
            messages: [...messages, m, { role: "tool", tool_call_id: call.id, content: ticket }],
        });
        assert.equal(result.choices[0].message.content.trim(), ticket);
    },
    async length() {
        const r = await sdk.chat.completions.create({
            ...chat,
            messages: [user("List all numbers from 1 to 100.")],
            max_tokens: 16,
        });
        assert.equal(r.choices[0].finish_reason, "length");
        assert.ok(r.usage.completion_tokens <= 16);
    },
    async responsesStream() {
        const stream = sdk.responses.stream({ ...resp, input: "Reply only " + ticket, max_output_tokens: 256 });
        const result = await stream.finalResponse();
        assert.equal(result.output_text.trim(), ticket);
        assert.equal(result.status, "completed");
    },
    async previous() {
        const first = await sdk.responses.create({
            ...resp,
            store: true,
            input: "Remember " + ticket + ". Reply OK.",
        });
        assert.equal(first.store, true);
        const r = await sdk.responses.create({
            ...resp,
            previous_response_id: first.id,
            input: "Return only the value I asked you to remember.",
        });
        assert.equal(r.output_text.trim(), ticket);
    },
    async compact() {
        const r = await sdk.responses.compact({
            ...resp,
            input: [user("Remember the code " + ticket + " for later."), { role: "assistant", content: "OK" }],
        });
        assert.equal(r.object, "response.compaction");
        assert.ok(r.output.some((i) => i.type === "compaction"));
        const next = await sdk.responses.create({
            ...resp,
            input: [...r.output, user("Repeat only the code I gave you.")],
        });
        assert.equal(next.output_text.trim(), ticket);
    },
    async errors() {
        await assert.rejects(
            sdk.chat.completions.create({ ...chat, messages: [user("unused")], temperature: 0 }),
            (e) => e.status === 400 && e.param === "temperature" && !!e.requestID,
        );
    },
};
try {
    for (const [key, test] of Object.entries(tests)) {
        if (process.env.CASES && !process.env.CASES.split(",").includes(key)) {
            continue;
        }
        try {
            await test();
            console.log("PASS", key);
        } catch (e) {
            console.error(
                "FAIL",
                key,
                e.name,
                e.status,
                e.code,
                e.param,
                e.stack
                    ?.split("\n")
                    .find((l) => l.includes("verify-api.mjs:"))
                    ?.trim(),
            );
            process.exitCode = 1;
        }
    }
} finally {
    g.close?.();
}
