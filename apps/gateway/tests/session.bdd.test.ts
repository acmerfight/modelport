import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Item } from "../src/contracts/wire.ts";
import { Session } from "../src/provider/session.ts";
import { providerPeer } from "./support/provider.ts";
import type { TestContext } from "./support/scenario.ts";
import { required, scenario } from "./support/scenario.ts";

function setup(t: TestContext) {
    const old = process.env["CODEX_HOME"];
    const home = mkdtempSync(join(tmpdir(), "dummy-session-"));
    process.env["CODEX_HOME"] = home;
    writeFileSync(join(home, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "fake" } }));
    t.after(() => {
        rmSync(home, { recursive: true, force: true });
        if (old) {
            process.env["CODEX_HOME"] = old;
        } else {
            delete process.env["CODEX_HOME"];
        }
    });
}
const done = (output: Item[], id = "resp") => ({
    type: "response.completed",
    response: { output, id },
});
const answer = done([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ready" }] }]);
const call = { type: "function_call", name: "lookup", arguments: "{}", call_id: "A" };
scenario(
    "Given a live session with a pending tool, When the result is submitted and history compacted, Then only matching results advance the conversation",
    async (t) => {
        setup(t);
        const { provider, requests } = await providerPeer(t, {
            respond(body, index) {
                const last = required(body.input.at(-1));
                if (last.type === "compaction_trigger") {
                    return { events: [done([{ type: "compaction", encrypted_content: "summary" }])] };
                }
                if (index === 1) {
                    return { events: [done([call, ...answer.response.output])] };
                }
                return { events: [answer] };
            },
        });
        const s = new Session({ transport: "sse", provider });
        const r = await s.send("lookup");
        assert.equal(required(r.calls[0]).call_id, "A");
        assert.equal(r.text, "ready");
        await assert.rejects(s.send("later"), /pending/);
        await assert.rejects(s.compact(), /idle/);
        await assert.rejects(s.submit([{ call_id: "wrong", output: "ok" }]), /Invalid/);
        await s.submit([{ call_id: "A", output: "ok" }]);
        await assert.rejects(s.submit([{ call_id: "A", output: "ok" }]), /pending/);
        assert.equal(required(requests[1]).input.at(-1)?.type, "function_call_output");
        assert.equal((await s.compact()).after, 1);
        await s.send("next");
        assert.equal(required(requests[2]).input.at(-1)?.type, "compaction_trigger");
        assert.equal(required(requests[3]).input[0]?.type, "compaction");
        assert.ok(!required(requests[3]).input.some((i) => i.type === "function_call_output"));
        assert.equal(required(requests[0]).client_metadata.thread_id, required(requests[3]).client_metadata.thread_id);
        assert.notEqual(required(requests[0]).client_metadata.turn_id, required(requests[3]).client_metadata.turn_id);
    },
);
scenario(
    "Given a stale continuation, When a WebSocket connection breaks after partial output, Then only the stale ID is retried",
    async (t) => {
        setup(t);
        const { provider, frames } = await providerPeer(t, {
            respond(frame) {
                if (frame.previous_response_id && frame.input.at(-1)?.content?.[0]?.text === "two") {
                    return { events: [{ type: "error", code: "previous_response_not_found" }] };
                }
                if (frame.input.at(-1)?.content?.[0]?.text === "three") {
                    return { events: [{ type: "response.output_text.delta", delta: "unfinished" }], disconnect: true };
                }
                return { events: [answer] };
            },
        });
        const s = new Session({ provider });
        await s.send("one");
        await s.send("two");
        assert.equal(required(frames[1]).previous_response_id, "resp");
        assert.equal(required(frames[1]).input.length, 1);
        assert.ok(!required(frames[2]).previous_response_id);
        assert.ok(required(frames[2]).input.length > 3);
        await assert.rejects(s.send("three"), /closed before completion/);
        assert.equal(frames.length, 4);
        assert.equal(s.historySize, 4);
        s.disconnect();
    },
);
