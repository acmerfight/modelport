import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readUsage } from "../../src/domain/streaming.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { expectValue } from "../support/acceptance.ts";
import { replies } from "../support/responses.ts";

// Real paired requests: compare rotating versus stable session keys.
// Different short test markers at the beginning prevent cross-group prefix hits.

const token = newToken();
const gateway = await startGateway({ token });
const series = ["rotating", "stable"];
const marker = series.map(() => randomUUID());
const common = Array.from(
    { length: 350 },
    (_, i) => "Sample " + i + " is an immutable value for the cache experiment.",
).join("\n");
type Sample = { input: number; cached: number };
const rows: Sample[][] = [[], []];
try {
    for (let round = 0; round < 5; round++) {
        for (const group of round % 2 ? [1, 0] : [0, 1]) {
            const expected = randomUUID().slice(0, 8);
            const r = await fetch(gateway.url + "/responses", {
                signal: AbortSignal.timeout(180000),
                method: "POST",
                headers: { authorization: "Bearer " + token, "content-type": "application/json" },
                body: JSON.stringify({
                    model: "gpt-6.3-astra",
                    stream: false,
                    reasoning: { effort: "low" },
                    prompt_cache_key: group ? marker[group] : randomUUID(),
                    instructions: "Fixture " + marker[group] + "\n" + common + "\nReturn only the requested string.",
                    input: "Echo just " + expected,
                }),
            });
            assert.equal(r.status, 200);
            const response = replies.generation.parse(await r.json());
            const text = response.output
                .flatMap((o) => o.content ?? [])
                .map((c) => c.text ?? "")
                .join("");
            assert.equal(text.trim(), expected);
            const u = readUsage(response.usage);
            assert.ok(u?.input != null && u.input > 0 && u.cached != null);
            expectValue(rows[group]).push({ input: u.input, cached: u.cached });
            console.log(series[group], round + 1, u.cached, "/", u.input);
        }
    }
    for (const i of [0, 1]) {
        const ratio = (arr: Sample[]) =>
            (100 * arr.reduce((sum, r) => sum + r.cached, 0)) / arr.reduce((sum, r) => sum + r.input, 0);
        console.log(
            series[i],
            "including cold",
            ratio(expectValue(rows[i])).toFixed(2),
            "%",
            "warm",
            ratio(expectValue(rows[i]).slice(1)).toFixed(2),
            "%",
        );
    }
} finally {
    gateway.close();
}
