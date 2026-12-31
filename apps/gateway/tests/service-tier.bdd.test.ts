import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import { newToken, startGateway } from "../src/main.ts";
import { openMonthly } from "../src/service/monthly.ts";
import { replies } from "../tools/support/responses.ts";
import { lastText, scenario, type TestContext } from "./support/scenario.ts";

const model = "gpt-6.3-astra";
const levels = ["low", "medium", "high", "xhigh", "max", "ultra"];
const messages = [{ role: "user", content: "hello" }];
async function fixture(t: TestContext) {
    const ledger = await openMonthly(":memory:");
    const member = ledger.issue("tier", "tier@example.test");
    const owner = newToken();
    const wait = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const gateway = await startGateway({
        token: owner,
        monthly: ledger,
        models: [{ id: model, levels, effort: "medium", lite: true }],
        scheduling: { capacity: 1, maxQueued: 0 },
        async *send({ body }, signal) {
            if (lastText(body) === "hold") {
                entered.resolve();
                await wait.promise;
                signal.throwIfAborted();
            }
            const content = [
                {
                    type: "output_text",
                    text: JSON.stringify({ tier: body.service_tier, effort: body.reasoning?.effort }),
                },
            ];
            yield {
                type: "response.completed",
                response: {
                    status: "completed",
                    id: "resp_" + crypto.randomUUID(),
                    output: [{ type: "message", role: "assistant", content }],
                    usage: {
                        input_tokens: 100,
                        input_tokens_details: { cached_tokens: 0 },
                        output_tokens: 10,
                        total_tokens: 110,
                    },
                },
            };
        },
    });
    t.after(() => {
        wait.resolve();
        gateway.close();
        ledger.close();
    });
    const post = (path: string, fields: object, key = member.key, compressed = false) => {
        const json = JSON.stringify({ model, ...fields });
        return fetch(gateway.url + path, {
            method: "POST",
            headers: {
                authorization: "Bearer " + key,
                "content-type": "application/json",
                "x-local-param-policy": "compatible",
                ...(compressed ? { "content-encoding": "zstd" } : {}),
            },
            body: compressed ? zstdCompressSync(Buffer.from(json)) : json,
            signal: t.signal,
        });
    };
    return {
        post,
        owner,
        base: gateway.url,
        enableWeb(web: string) {
            ledger.manage({ action: "link", email: "tier@example.test", web });
        },
        entered: entered.promise,
        release: () => wait.resolve(),
        usage: () => ledger.info(member.id),
    };
}

async function denied(response: Response, param = "service_tier") {
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("x-should-retry"), "false");
    assert.equal(response.headers.has("x-local-queue-ms"), false);
    const { error } = replies.failure.parse(await response.json());
    assert.equal(error.code, "unsupported_service_tier");
    assert.equal(error.param, param);
    assert.match(error.message, /Standard/);
}

scenario(
    "Given a Standard plan, When any generation protocol asks for another tier, Then it gets an actionable error before admission and no reservation",
    async (t) => {
        const { post, owner, usage } = await fixture(t);
        const routes = [
            ["/responses", { input: "hello", stream: true }],
            ["/responses/compact", { input: "hello" }],
            ["/chat/completions", { messages }],
            ["/messages", { messages, max_tokens: 256 }],
            ["/images/generations", { prompt: "draw" }],
        ] as const;
        for (const [path, request] of routes) {
            for (const value of [
                "fast",
                "priority",
                "ultrafast",
                "flex",
                "new-tier",
                "FAST",
                "",
                null,
                false,
                {},
                ["default"],
            ]) {
                await denied(await post(path, { ...request, service_tier: value }));
            }
        }
        await denied(
            await post("/messages", { messages, max_tokens: 256, speed: "fast", service_tier: "standard_only" }),
            "speed",
        );
        await denied(await post("/responses", { input: "hello", service_tier: "priority" }, owner));
        assert.partialDeepStrictEqual(usage(), {
            pending: 0,
            reserved_points: 0,
            used_points: 0,
            tokens: { requests: 0 },
        });
    },
);
scenario(
    "Given the only slot is occupied, When a large or compressed request asks for Fast, Then a tier error takes precedence over queue rejection",
    async (t) => {
        const g = await fixture(t);
        const held = g.post("/responses", { input: "hold" });
        await g.entered;
        try {
            for (const compressed of [false, true]) {
                await denied(
                    await g.post(
                        "/responses",
                        { input: "x".repeat(70000), service_tier: "fast" },
                        undefined,
                        compressed,
                    ),
                );
            }
            assert.equal(g.usage().pending, 1);
        } finally {
            g.release();
            await (await held).arrayBuffer();
        }
        assert.equal(g.usage().tokens.requests, 1);
    },
);
scenario(
    "Given Standard speed, When the client selects reasoning effort, Then it keeps the requested effort with the native Codex Standard representation",
    async (t) => {
        const { post, usage } = await fixture(t);
        for (const effort of levels) {
            for (const service_tier of [undefined, "auto", "default"]) {
                const r = await post("/responses", { input: "hello", reasoning: { effort }, service_tier });
                assert.equal(r.status, 200);
                assert.ok((await r.text()).includes(JSON.stringify(JSON.stringify({ effort }))));
            }
        }
        const chat = await post("/chat/completions", { messages, reasoning_effort: "high", service_tier: "auto" });
        assert.equal(chat.status, 200);
        assert.ok((await chat.text()).includes(JSON.stringify(JSON.stringify({ effort: "high" }))));
        const msg = await post("/messages", {
            messages,
            max_tokens: 256,
            service_tier: "standard_only",
            speed: "standard",
        });
        assert.equal(msg.status, 200);
        await msg.arrayBuffer();
        assert.equal(usage().tokens.requests, levels.length * 3 + 2);
    },
);

scenario(
    "Given a rejected Web delivery, When the user corrects the tier, Then the same request ID can settle exactly once",
    async (t) => {
        const { base, enableWeb, usage } = await fixture(t);
        const web = "sk-web-" + randomBytes(32).toString("hex");
        enableWeb(web);
        const attempt = crypto.randomUUID();
        const headers = {
            authorization: "Bearer " + web,
            "x-modelport-attempt": attempt,
            "idempotency-key": attempt,
            "content-type": "application/json",
        };
        const send = (service_tier: string) =>
            fetch(base + "/internal/delivery", {
                method: "POST",
                headers,
                body: JSON.stringify({ model, input: "hello", stream: true, service_tier }),
                signal: t.signal,
            });
        await denied(await send("priority"));
        assert.partialDeepStrictEqual(usage(), { pending: 0, used_points: 0, reserved_points: 0 });
        const r = await send("default");
        assert.equal(r.status, 200);
        assert.match(await r.text(), /response.completed/);
        assert.equal(usage().pending, 1);
        for (let n = 0; n < 2; n++) {
            const ack = await fetch(base + "/internal/delivery", { method: "PUT", headers, signal: t.signal });
            assert.equal(ack.status, 204);
        }
        assert.partialDeepStrictEqual(usage(), { pending: 0, tokens: { requests: 1 }, reserved_points: 0 });
    },
);
