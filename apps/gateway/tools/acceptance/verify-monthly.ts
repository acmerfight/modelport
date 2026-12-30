import assert from "node:assert/strict";
import { sharedGateway } from "../../src/cli/shared.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { currentAccount } from "../../src/provider/direct.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import { replies } from "../support/responses.ts";

const live = await sharedGateway();
const db = await openMonthly(":memory:");
const { key } = db.issue("temporary", "temporary@example.test");
const gw = await startGateway({
    token: newToken(),
    models: live.models,
    monthly: db,
    expectedAccount: currentAccount(),
});
const headers = { authorization: "Bearer " + key, "content-type": "application/json" };
const get = async () =>
    replies.plan.parse(await (await fetch(gw.url + "/usage", { signal: AbortSignal.timeout(10000), headers })).json());
try {
    const before = await get();
    const res = await fetch(gw.url + "/chat/completions", {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
            model: "gpt-6.3-astra",
            reasoning_effort: "low",
            messages: [{ role: "user", content: "Reply only OK" }],
            max_completion_tokens: 64,
        }),
    });
    assert.equal(res.status, 200);
    const { usage } = replies.chat.parse(await res.json());
    const after = await get();
    const cached = usage.prompt_tokens_details.cached_tokens;
    const points = ((usage.prompt_tokens - cached) * 800 + cached * 40 + usage.completion_tokens * 4000) / 1e6;
    console.log({
        input: usage.prompt_tokens,
        cached,
        output: usage.completion_tokens,
        before: before.remaining_points,
        used: after.used_points,
        expected: points,
        remaining: after.remaining_points,
        pending: after.pending,
    });
    assert.equal(after.used_points, points);
    assert.equal(after.pending, 0);
} finally {
    gw.close();
    db.close();
}
