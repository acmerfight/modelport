import { randomBytes } from "node:crypto";
import { ask } from "../../src/provider/session.ts";

const transport = process.argv[2] ?? "sse";
const expected = "direct-ok-" + randomBytes(6).toString("hex");
try {
    const result = await ask("Reply with exactly " + expected + " and nothing else.", { transport });
    if (result.text.trim() !== expected) {
        throw new Error("Mismatched reply");
    }
    console.log("PASS", transport, expected, "response.completed", result.model, "tokens", result.usage?.total_tokens);
} catch (e) {
    if (!(e instanceof Error)) {
        throw e;
    }
    console.error("FAIL", e.message);
    process.exitCode = 1;
}
