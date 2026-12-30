import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { failure } from "../src/domain/streaming.ts";
import { newToken, startGateway } from "../src/main.ts";
import { openMonthly } from "../src/service/monthly.ts";
import { scenario, type TestContext } from "./support/scenario.ts";

const entry = fileURLToPath(new URL("../src/cli/codex-tools.ts", import.meta.url));
const model = "gpt-6.2-sol";
const jpg = Buffer.from([255, 216, 255, 224, 1, 2, 3, 255, 217]);
const picture = jpg.toString("base64");
const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, total_tokens: 110 };

async function setup(t: TestContext) {
    const home = mkdtempSync(join(tmpdir(), "codex-tools-"));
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
                          result: prompt === "broken" ? "YQ==" : picture,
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
    const client = new Client({ name: "local-agent", version: "1" });
    t.after(async () => {
        await client.close();
        gw.close();
        db.close();
        rmSync(home, { recursive: true, force: true });
    });
    await client.connect(
        new StdioClientTransport({
            command: process.execPath,
            args: [entry, gw.url],
            env: { HOME: home, MODELPORT_API_KEY: member.key, MODELPORT_MODEL: model },
            stderr: "ignore",
        }),
    );
    return {
        client,
        db,
        waiting: waiting.promise,
        cancelled: cancelled.promise,
        usage: () => db.info(member.id),
        dir: join(home, ".modelport-images"),
    };
}

scenario(
    "Given a scoped key, When a Codex MCP client searches, draws and edits its saved image, Then sources and private files are usable and all three operations share one plan",
    async (t) => {
        const { client, dir, usage } = await setup(t);
        assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), [
            "edit_image",
            "generate_image",
            "web_search",
        ]);
        const lookup = await client.callTool({ name: "web_search", arguments: { query: "example" } });
        assert.match(JSON.stringify(lookup.content), /The example answer/);
        assert.match(JSON.stringify(lookup.content), /https:\/\/example.org/);
        assert.doesNotMatch(JSON.stringify(lookup.content), /javascript:/);
        const draw = await client.callTool({ name: "generate_image", arguments: { prompt: "orange" } });
        assert.ok(!draw.isError);
        const file = readdirSync(dir)[0];
        assert.ok(file);
        assert.ok(JSON.stringify(draw.content).includes(file));
        assert.deepEqual(readFileSync(join(dir, file)), jpg);
        const edit = await client.callTool({ name: "edit_image", arguments: { prompt: "green", filename: file } });
        assert.ok(!edit.isError);
        assert.equal(readdirSync(dir).length, 2);
        assert.equal(usage().web_search.count, 1);
        assert.equal(usage().image_generation.count, 2);
        assert.equal(usage().pending, 0);
    },
);
scenario(
    "Given a local image vault, When a caller names a symlink, receives corrupt data or loses access, Then no outside file is submitted and no image is published",
    async (t) => {
        const { client, dir, db, usage } = await setup(t);
        const draw = () => client.callTool({ name: "generate_image", arguments: { prompt: "broken" } });
        assert.equal((await draw()).isError, true);
        const outside = join(dir, "..", "outside.jpg");
        writeFileSync(outside, jpg);
        symlinkSync(outside, join(dir, "link.jpg"));
        const used = usage().used_points;
        const traversal = await client.callTool({
            name: "edit_image",
            arguments: { filename: "../outside.jpg", prompt: "green" },
        });
        assert.match(JSON.stringify(traversal.content), /invalid_filename/);
        const bad = await client.callTool({ name: "edit_image", arguments: { prompt: "green", filename: "link.jpg" } });
        assert.equal(bad.isError, true);
        assert.equal(usage().used_points, used);
        db.revoke("trial");
        const denied = await draw();
        assert.equal(denied.isError, true);
        assert.match(JSON.stringify(denied.content), /invalid_api_key/);
        assert.doesNotMatch(JSON.stringify(denied.content), /sk-month-/);
        assert.deepEqual(readdirSync(dir), ["link.jpg"]);
    },
);

scenario(
    "Given a tool waiting for the provider, When Codex cancels it, Then provider work stops and no image is delivered",
    async (t) => {
        const { client, waiting, cancelled, usage } = await setup(t);
        const controller = new AbortController();
        const call = client.callTool(
            { name: "generate_image", arguments: { prompt: "wait" } },
            { signal: controller.signal },
        );
        await waiting;
        controller.abort();
        await assert.rejects(call);
        await cancelled;
        assert.equal(usage().image_generation.count, 0);
    },
);
scenario(
    "Given a key below the image reservation, When a user asks to draw, Then the tool reports insufficient balance with no debit",
    async (t) => {
        const { client, db, usage } = await setup(t);
        db.setLimits("trial", { points: 1 });
        const draw = await client.callTool({ name: "generate_image", arguments: { prompt: "orange" } });
        assert.equal(draw.isError, true);
        assert.match(JSON.stringify(draw.content), /insufficient_quota/);
        assert.equal(usage().used_points, 0);
        assert.equal(usage().reserved_points, 0);
    },
);

scenario(
    "Given a user setting up Codex, When they request the configuration, Then the tool prints local paths and an environment reference without disclosing the key",
    () => {
        const key = newToken();
        const config = execFileSync(process.execPath, [entry, "--config"], {
            encoding: "utf8",
            env: { MODELPORT_API_KEY: key },
            timeout: 5000,
            stdio: ["ignore", "pipe", "ignore"],
        });
        assert.ok(!config.includes(key));
        assert.ok(config.includes(JSON.stringify(process.execPath)));
        assert.ok(config.includes(JSON.stringify(entry)));
        assert.match(config, /\[mcp_servers\.modelport\]/);
        assert.match(config, /env_vars = \["MODELPORT_API_KEY"/);
    },
);
