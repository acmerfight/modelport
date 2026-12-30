import assert from "node:assert/strict";
import { failure } from "../src/domain/streaming.ts";
import { newToken, startGateway } from "../src/main.ts";
import { toolClient } from "../src/provider/tool-client.ts";
import { openMonthly } from "../src/service/monthly.ts";
import { scenario, type TestContext } from "./support/scenario.ts";

const model = "gpt-6.2-sol";
const jpg = Buffer.from([255, 216, 255, 224, 1, 2, 3, 255, 217]);
const picture = jpg.toString("base64");
const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, total_tokens: 110 };

async function setup(t: TestContext) {
    const db = await openMonthly(":memory:");
    const member = db.issue("trial", "trial@example.test", { models: [model], defaultModel: model, days: 1 });
    const waiting = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const gw = await startGateway({
        models: [{ id: model, lite: true, input: ["text", "image"] }],
        monthly: db,
        token: newToken(),
        async *send({ body, headers }, signal) {
            if (
                headers["x-openai-internal-codex-responses-lite"] ||
                body.tool_choice !== "required" ||
                body.tools?.length !== 1
            ) {
                throw failure("unsupported_value", 400);
            }
            const parts = body.input.at(-1)?.content;
            if (!Array.isArray(parts)) {
                throw failure("invalid_value", 400);
            }
            const prompt = parts.find((p) => p.type === "input_text")?.text;
            if (prompt === "wait") {
                waiting.resolve();
                await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
                cancelled.resolve();
                signal.throwIfAborted();
            }
            const source = parts.find((p) => p.type === "input_image");
            const lookup = body.tools[0]?.type === "web_search";
            if (lookup && (!body.tools[0]?.["external_web_access"] || source)) {
                throw failure("invalid_value", 400);
            }
            if (
                !lookup &&
                (body.tools[0]?.type !== "image_generation" ||
                    (prompt === "green" && source?.image_url !== `data:image/jpeg;base64,${picture}`))
            ) {
                throw failure("invalid_value", 400);
            }
            const output = lookup
                ? [
                      {
                          type: "web_search_call",
                          status: "completed",
                          action: { sources: [{ url: "https://example.org/" }, { url: "javascript:bad" }] },
                      },
                      {
                          type: "message",
                          role: "assistant",
                          content: [{ type: "output_text", text: "The example answer." }],
                      },
                  ]
                : [
                      {
                          type: "image_generation_call",
                          id: "ig_1",
                          action: source ? "edit" : "generate",
                          status: "completed",
                          result: picture,
                      },
                  ];
            yield {
                type: "response.completed",
                response: {
                    id: "resp_qa",
                    status: "completed",
                    output,
                    usage,
                    ...(!lookup && { tool_usage: { image_gen: { input_tokens: 10, output_tokens: 100 } } }),
                },
            };
        },
    });
    t.after(() => {
        gw.close();
        db.close();
    });
    return {
        request: toolClient(gw.url, member.key, model),
        db,
        waiting: waiting.promise,
        cancelled: cancelled.promise,
        usage: () => db.info(member.id),
    };
}

scenario(
    "Given a scoped key, When a client searches, draws and edits, Then sources are usable and all operations share the same balance",
    async (t) => {
        const { request, usage } = await setup(t);
        const signal = t.signal;
        const lookup = await request({ type: "web_search", query: "example" }, signal);
        assert.match(lookup, /The example answer/);
        assert.ok(lookup.includes("https://example.org/"));
        assert.doesNotMatch(lookup, /javascript:/);
        const image = await request({ type: "image_generation", prompt: "orange" }, signal);
        assert.equal(image, picture);
        const edited = await request(
            { type: "image_generation", prompt: "green", image: `data:image/jpeg;base64,${image}` },
            signal,
        );
        assert.equal(edited, picture);
        assert.equal(usage().web_search.count, 1);
        assert.equal(usage().image_generation.count, 2);
        assert.equal(usage().pending, 0);
    },
);

scenario(
    "Given a revoked key, When a user requests an image, Then access is refused without a charge or exposed credentials",
    async (t) => {
        const { request, db, usage } = await setup(t);
        db.revoke("trial");
        await assert.rejects(request({ type: "image_generation", prompt: "orange" }, t.signal), {
            code: "invalid_api_key",
            message: "Tool request failed",
        });
        assert.equal(usage().used_points, 0);
    },
);

scenario(
    "Given an active generation, When the client cancels, Then provider work stops and no image is delivered",
    async (t) => {
        const { request, waiting, cancelled, usage } = await setup(t);
        const controller = new AbortController();
        const call = request(
            { type: "image_generation", prompt: "wait" },
            AbortSignal.any([controller.signal, t.signal]),
        );
        await waiting;
        controller.abort();
        await assert.rejects(call);
        await cancelled;
        assert.equal(usage().image_generation.count, 0);
    },
);
scenario(
    "Given a key below the image reservation, When a user asks to draw, Then the gateway reports insufficient balance with no debit",
    async (t) => {
        const { request, db, usage } = await setup(t);
        db.setLimits("trial", { points: 1 });
        await assert.rejects(request({ type: "image_generation", prompt: "orange" }, t.signal), {
            code: "insufficient_quota",
        });
        assert.equal(usage().used_points, 0);
        assert.equal(usage().reserved_points, 0);
    },
);
