import assert from "node:assert/strict";
import { newToken, startGateway } from "../src/main.ts";
import { selectableModels } from "../src/provider/models.ts";
import { openMonthly } from "../src/service/monthly.ts";
import { scenario } from "./support/scenario.ts";

scenario(
    "Given a Lite upstream and a restricted plan, When Codex discovers its catalog, Then the member gets full Responses for only authorized models without changing upstream defaults",
    async (t) => {
        const db = await openMonthly(":memory:");
        const owner = newToken();
        const first = {
            slug: "gpt-6.2-sol",
            visibility: "list",
            use_responses_lite: true,
            input_modalities: ["text", "image"],
        };
        const other = { ...first, slug: "gpt-6.3-astra" };
        const models = selectableModels({ models: [first, other] });
        const member = db.issue("qa", "qa@example.test", { models: [first.slug], effort: "medium", days: 1 });
        const gateway = await startGateway({ token: owner, monthly: db, models });
        t.after(() => {
            gateway.close();
            db.close();
        });
        const read = (key: string) =>
            fetch(`${gateway.url}/models?client_version=0.180.0`, {
                headers: { authorization: `Bearer ${key}`, connection: "close" },
                signal: t.signal,
            });
        const subscriber: unknown = await (await read(member.key)).json();
        assert.partialDeepStrictEqual(subscriber, {
            models: [{ ...first, default_reasoning_level: "medium", use_responses_lite: false }],
        });
        assert.ok(!JSON.stringify(subscriber).includes(other.slug));
        const original: unknown = await (await read(owner)).json();
        assert.partialDeepStrictEqual(original, { models: [first, other] });
        db.revoke("qa");
        assert.equal((await read(member.key)).status, 401);
    },
);
