// Real paired requests: compare rotating versus stable session keys.
// Different short test markers at the beginning prevent cross-group prefix hits.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { newToken, startGateway } from "../src/gateway.mjs";
import { readUsage } from "../src/streaming.mjs";

const token = newToken();
const gateway = await startGateway({ token });
const series = ["rotating", "stable"];
const marker = series.map(() => randomUUID());
const common = Array.from(
    { length: 350 },
    (_, i) => "Sample " + i + " is an immutable value for the cache experiment.",
).join("\n");
const rows = [[], []];
try {
    for (let round = 0; round < 5; round++) {
        for (const group of round % 2 ? [1, 0] : [0, 1]) {
            const expected = randomUUID().slice(0, 8);
            const r = await fetch(gateway.url + "/responses", {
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
            const response = await r.json();
            const text = response.output
                .flatMap((o) => o.content ?? [])
                .map((c) => c.text ?? "")
                .join("");
            assert.equal(text.trim(), expected);
            const u = readUsage(response.usage);
            assert.ok(u?.input > 0 && u.cached != null);
            rows[group].push(u);
            console.log(series[group], round + 1, u.cached, "/", u.input);
        }
    }
    for (const i of [0, 1]) {
        const ratio = (arr) =>
            (100 * arr.reduce((sum, r) => sum + r.cached, 0)) / arr.reduce((sum, r) => sum + r.input, 0);
        console.log(
            series[i],
            "including cold",
            ratio(rows[i]).toFixed(2),
            "%",
            "warm",
            ratio(rows[i].slice(1)).toFixed(2),
            "%",
        );
    }
} finally {
    gateway.close();
}
