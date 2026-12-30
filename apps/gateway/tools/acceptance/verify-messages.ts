import assert from "node:assert/strict";
import { sharedGateway } from "../../src/cli/shared.ts";
import { localRequire as require } from "../../src/config/dependencies.ts";

function errorType(e: Error) {
    if ("error" in e && e.error && typeof e.error === "object" && "error" in e.error) {
        const detail = e.error.error;
        if (detail && typeof detail === "object" && "type" in detail) {
            return detail.type;
        }
    }
    return undefined;
}

// Live SDK smoke test. Uses the local owner key and makes two inference requests.

const Anthropic = require("@anthropic-ai/sdk").default;
const { url, token } = await sharedGateway();
const sdk = new Anthropic({ baseURL: url.slice(0, -3), apiKey: token, maxRetries: 0, timeout: 60000 });
const base = {
    model: "gpt-6.3-astra",
    max_tokens: 256,
    output_config: { effort: "low" },
    tools: [
        {
            name: "read_code",
            description: "Return the test code",
            input_schema: { type: "object", properties: {} },
        },
    ],
    messages: [{ role: "user", content: "Call read_code once and answer only with the returned test code." }],
};
try {
    const msg = await sdk.messages.stream({ ...base, tool_choice: { type: "tool", name: "read_code" } }).finalMessage();
    const tool = msg.content.find((i: { type: string }) => i.type === "tool_use");
    assert.equal(msg.stop_reason, "tool_use");
    assert.equal(tool.name, "read_code");
    console.log("PASS Messages streaming tool");
    const result = await sdk.messages.create({
        ...base,
        messages: [
            ...base.messages,
            { role: "assistant", content: msg.content },
            { role: "user", content: [{ type: "tool_result", tool_use_id: tool.id, content: "Y3K52" }] },
        ],
    });
    assert.equal(result.stop_reason, "end_turn");
    assert.equal(result.content.find((i: { type: string }) => i.type === "text")?.text.trim(), "Y3K52");
    console.log("PASS Messages JSON tool result");
} catch (e) {
    if (!(e instanceof Error)) {
        throw e;
    }
    console.error(
        "Messages test failed",
        e.name,
        "status" in e ? e.status : undefined,
        errorType(e),
        "code" in e ? e.code : undefined,
    );
    process.exitCode = 1;
}
