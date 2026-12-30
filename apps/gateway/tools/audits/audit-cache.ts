import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { sharedGateway } from "../../src/cli/shared.ts";
import { expectValue } from "../support/acceptance.ts";
import { replies } from "../support/responses.ts";

// Live prefix-cache experiment. Synthetic content, single concurrency, no retries.

const { url, token } = await sharedGateway();
const model = "gpt-6.3-astra";
const headerTest = process.argv.includes("--headers");
const writeTest = process.argv.includes("--writes");
const groups = writeTest
    ? ["responses-writes", "chat-writes"]
    : headerTest
      ? ["responses-header", "chat-header"]
      : [
            "responses-fixed",
            "responses-rotating",
            "responses-none",
            "responses-changing-prefix",
            "chat-fixed",
            "chat-none",
        ];
const keys = groups.map(() => randomUUID());
const fixture = Array.from(
    { length: 200 },
    (_, i) => "Entry " + i + " is an immutable fixture for a prefix test.",
).join("\n");
const rows = [];
for (let round = 0; round < 5; round++) {
    for (let step = 0; step < groups.length; step++) {
        const index = (step + round) % groups.length;
        const group = expectValue(groups[index]),
            chat = group.startsWith("chat");
        const expected = randomUUID().slice(0, 8);
        const prefix =
            "Dataset " +
            (group.endsWith("changing-prefix") ? randomUUID() : keys[index]) +
            "\n" +
            fixture +
            "\nReply with the requested string only.";
        const prompt = "Return only " + expected;
        const prompt_cache_key =
            group.endsWith("none") || headerTest ? undefined : group.endsWith("rotating") ? randomUUID() : keys[index];
        const input = chat
            ? {
                  messages: [
                      { role: "developer", content: prefix },
                      { role: "user", content: prompt },
                  ],
                  reasoning_effort: "low",
                  max_completion_tokens: 64,
              }
            : { instructions: prefix, input: prompt, reasoning: { effort: "low" }, max_output_tokens: 64 };
        const started = Date.now();
        const res = await fetch(url + (chat ? "/chat/completions" : "/responses"), {
            method: "POST",
            headers: {
                ...(headerTest ? { "session-id": keys[index] } : {}),
                authorization: "Bearer " + token,
                "content-type": "application/json",
            },
            body: JSON.stringify({ model, ...input, prompt_cache_key }),
            signal: AbortSignal.timeout(60000),
            redirect: "error",
        });
        const data = replies.generation.parse(await res.json());
        const output = chat
            ? data.choices?.[0]?.message?.content
            : data.output
                  ?.flatMap((i) => i.content ?? [])
                  .map((c) => c.text ?? "")
                  .join("");
        const u = data.usage;
        const row = {
            group,
            round: round + 1,
            status: res.status,
            ok: output?.trim() === expected,
            ms: Date.now() - started,
            input: u?.input_tokens ?? u?.prompt_tokens,
            cached: u?.input_tokens_details?.cached_tokens ?? u?.prompt_tokens_details?.cached_tokens,
            written: (u?.input_tokens_details ?? u?.prompt_tokens_details)?.cache_write_tokens,
            ttl: (u?.input_tokens_details ?? u?.prompt_tokens_details)?.cache_write_tokens_details,
            output: u?.output_tokens ?? u?.completion_tokens,
        };
        rows.push(row);
        console.log(group, round + 1, row.status, row.ok, row.cached, row.input);
        writeFileSync(
            new URL(
                writeTest
                    ? "../../.local/cache-writes.json"
                    : headerTest
                      ? "../../.local/cache-headers.json"
                      : "../../.local/cache-audit.json",
                import.meta.url,
            ),
            JSON.stringify(rows, null, 2),
            { mode: 0o600 },
        );
        if (!res.ok) {
            throw Error("HTTP " + res.status);
        }
    }
}
