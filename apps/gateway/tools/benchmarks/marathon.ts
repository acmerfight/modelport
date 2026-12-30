import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Session } from "../../src/provider/session.ts";

const rand = () => randomBytes(4).toString("hex");
const key = rand(),
    token = rand();
const transport = process.argv[2] ?? "ws";
const session = new Session({
    transport,
    tools: [
        {
            type: "function",
            name: "read_ticket",
            description: "Return the second short code for a specific ticket.",
            parameters: {
                type: "object",
                properties: { ticket: { type: "string" } },
                required: ["ticket"],
                additionalProperties: false,
            },
            strict: true,
        },
    ],
    instructions:
        "This is a protocol test. Respond exactly as requested with plain text. Remember the initial anchor and the result of read_ticket for the full session, including after compaction. Only call read_ticket when explicitly asked.",
});
let calls = 0,
    requests = 0,
    turns = 0,
    total = 0,
    compact = false;
function count(result: Awaited<ReturnType<Session["send"]>>) {
    requests++;
    total += result.usage?.total_tokens ?? 0;
}
try {
    for (let turn = 1; turn <= 22; turn++) {
        let expected = rand(),
            prompt = "Turn " + turn + ". Echo only " + expected;
        if (turn === 1) {
            expected = key;
            prompt = "Remember the anchor " + key + " for this conversation. Reply with just the anchor.";
        }
        if (turn === 3) {
            expected = token;
            prompt =
                "Call read_ticket for ticket A17 exactly once, remember the returned code for later turns and reply with just the code.";
        }
        if (turn === 6 || turn === 12 || turn === 16 || turn === 22) {
            expected = key + " " + token;
            prompt =
                "Recall the original anchor and the read_ticket result. Reply with only these two codes separated by a single space. No tool calls.";
        }
        if (turn === 12) {
            const stats = await session.compact();
            compact = true;
            console.log("COMPACT", stats.before, "->", stats.after, "items");
            total += stats.usage?.total_tokens ?? 0;
        }
        if (turn === 16 && transport !== "sse") {
            session.disconnect();
            console.log("INTENTIONAL DISCONNECT before turn", turn);
        }
        let result = await session.send(prompt);
        count(result);
        if (turn === 3) {
            assert.equal(result.calls.length, 1);
            const call = result.calls[0];
            assert.ok(call?.arguments);
            assert.equal(call.name, "read_ticket");
            assert.equal(JSON.parse(call.arguments).ticket, "A17");
            calls++;
            result = await session.submit([{ call_id: call.call_id, output: token }]);
            count(result);
        }
        assert.equal(result.text.trim(), expected);
        assert.equal(result.calls.length, 0);
        turns++;
        console.log(
            "PASS turn",
            turn,
            result.transport,
            "connections",
            session.connections,
            "items",
            session.historySize,
            "tokens",
            result.usage?.total_tokens ?? "-",
        );
    }
    if (transport === "ws") {
        assert.ok(session.connections >= 3 && session.connections < requests);
    }
    assert.equal(calls, 1);
    console.log(
        "PASS",
        JSON.stringify({
            turns,
            generationRequests: requests,
            compressionRequests: Number(compact),
            calls,
            compact,
            connections: session.connections,
            totalReportedTokens: total,
        }),
    );
} finally {
    session.disconnect();
}
