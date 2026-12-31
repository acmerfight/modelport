import assert from "node:assert/strict";
import { once } from "node:events";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { WebSocket } from "ws";
import { localRequire } from "../src/config/dependencies.ts";
import { failure } from "../src/domain/streaming.ts";
import { newToken, startGateway } from "../src/main.ts";
import { openMonthly } from "../src/service/monthly.ts";

import { scenario, type TestContext } from "./support/scenario.ts";

const model = "gpt-6.2-sol";
const jpg = Buffer.from([255, 216, 255, 224, 1, 2, 3, 255, 217]);
const picture = jpg.toString("base64");
const attachmentTurn = {
    model,
    input: [
        {
            role: "user",
            content: [
                { type: "input_text", text: "edit this" },
                { type: "input_image", image_url: "data:image/jpeg;base64," + picture },
            ],
        },
    ],
} as const;
const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, total_tokens: 110 };

async function setup(t: TestContext) {
    const db = await openMonthly(":memory:");
    const member = db.issue("trial", "trial@example.test", { models: [model], defaultModel: model, days: 1 });
    const waiting = Promise.withResolvers<void>();
    const blocked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const owner = newToken();
    const gw = await startGateway({
        sockets: true,
        models: [{ id: model, lite: true, input: ["text", "image"] }],
        monthly: db,
        token: owner,
        report(row) {
            if (row.error === "quota_reserved") {
                blocked.resolve();
            }
        },
        async *send({ body, headers }, signal) {
            if (body.tools?.length === 0 || !body.tools) {
                const content = body.input.at(-1)?.content;
                const id =
                    Array.isArray(content) &&
                    content
                        .find((part) => part.type === "input_text" && part.text?.includes("img_"))
                        ?.text?.match(/img_[0-9a-f]+/)?.[0];
                yield {
                    type: "response.completed",
                    response: {
                        id: "resp_attachment",
                        status: "completed",
                        usage,
                        output: [
                            {
                                type: "message",
                                role: "assistant",
                                content: [{ type: "output_text", text: id || "none" }],
                            },
                        ],
                    },
                };
                return;
            }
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
            if (prompt === "hold") {
                waiting.resolve();
                await release.promise;
            }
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
            const reason =
                prompt === "truncated" ? "max_output_tokens" : prompt === "filtered" ? "content_filter" : undefined;
            yield {
                type: reason ? "response.incomplete" : "response.completed",
                response: {
                    id: "resp_qa",
                    status: reason ? "incomplete" : "completed",
                    ...(reason && { incomplete_details: { reason } }),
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
        url: new URL("/mcp", gw.url),
        key: member.key,
        identity: member.id,
        owner,
        db,
        waiting: waiting.promise,
        blocked: blocked.promise,
        release: release.resolve,
        cancelled: cancelled.promise,
        usage: () => db.info(member.id),
    };
}

async function connect(t: TestContext, url: URL, key: string) {
    const client = new Client({ name: "agent", version: "1" });
    t.after(() => client.close());
    await client.connect(
        new StreamableHTTPClientTransport(url, {
            requestInit: { headers: { authorization: "Bearer " + key } },
        }),
    );
    return client;
}

scenario(
    "Given a personal key, When a remote agent searches, draws and edits, Then results share the existing allowance and only that key can reuse a recent image",
    async (t, clock) => {
        const { url, key, db, usage } = await setup(t);
        db.manage({ action: "link", email: "trial@example.test", web: "sk-web-" + "5".repeat(64) });
        const client = await connect(t, url, key);
        const tools = await client.listTools();
        assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), ["edit_image", "generate_image", "web_search"]);
        const search = await client.callTool({ name: "web_search", arguments: { query: "example" } });
        assert.deepEqual(search.content, [{ type: "text", text: "The example answer.\nhttps://example.org/" }]);
        const generate = {
            name: "generate_image",
            arguments: { prompt: "orange", request_id: "00000000-0000-4000-8000-000000000001" },
        };
        const image = await client.callTool(generate);
        assert.ok(Array.isArray(image.content));
        assert.deepEqual(image.content[1], { type: "image", data: picture, mimeType: "image/jpeg" });
        assert.ok(image.content[0]?.type === "text");
        const id = image.content[0].text;
        assert.match(id, /^img_[0-9a-f]+$/);
        const links = image.content[2];
        assert.ok(links?.type === "text");
        const urls = [...links.text.matchAll(/\((http:\/\/[^)]+)\)/g)].map((m) => new URL(m[1] ?? ""));
        assert.equal(urls.length, 2);
        for (const [i, target] of urls.entries()) {
            assert.equal(target.origin, url.origin);
            assert.ok(!target.href.includes(key));
            const response = await fetch(target, { signal: t.signal });
            assert.equal(response.headers.get("content-type"), "image/jpeg");
            assert.ok(response.headers.get("content-disposition")?.startsWith(i === 0 ? "inline" : "attachment"));
            assert.match(response.headers.get("cache-control") ?? "", /no-store/);
            assert.deepEqual(Buffer.from(await response.arrayBuffer()), jpg);
        }
        assert.equal((await client.callTool(generate)).isError, true);
        const edit = (agent: Client, source: string) =>
            agent.callTool({ name: "edit_image", arguments: { prompt: "green", image: source } });
        const other = db.issue("other", "other@example.test", { models: [model] });
        assert.equal((await edit(await connect(t, url, other.key), id)).isError, true);
        assert.equal((await edit(client, "http://127.0.0.1/")).isError, true);
        const edited = await edit(client, id);
        assert.ok(Array.isArray(edited.content));
        assert.deepEqual(edited.content[1], image.content[1]);
        await clock.tickAsync(900_001);
        const expired = await fetch(urls[0] ?? url, { signal: t.signal });
        await expired.body?.cancel();
        assert.equal(expired.status, 404);
        assert.equal((await edit(client, id)).isError, true);
        assert.equal(usage().image_generation.count, 2);
        assert.equal(usage().web_search.count, 1);
        assert.equal(usage().pending, 0);
        db.revoke("trial");
        await assert.rejects(client.listTools());
        assert.equal(usage().image_generation.count, 2);
    },
);

scenario(
    "Given a remote endpoint, When access or available balance is insufficient, Then tools cannot spend points",
    async (t) => {
        const { url, key, owner, usage, db } = await setup(t);
        const status = async (token: string, origin?: string) => {
            const res = await fetch(url, {
                method: "POST",
                signal: t.signal,
                headers: { authorization: "Bearer " + token, ...(origin && { origin }) },
            });
            await res.body?.cancel();
            return res.status;
        };
        assert.equal(await status("bad"), 401);
        assert.equal(await status(owner), 403);
        assert.equal(await status(key, "https://example.org"), 403);
        db.setLimits("trial", { points: 1 });
        const agent = await connect(t, url, key);
        const result = await agent.callTool({ name: "generate_image", arguments: { prompt: "orange" } });
        assert.ok(result.isError && Array.isArray(result.content) && result.content[0]?.type === "text");
        assert.match(result.content[0].text, /insufficient_quota/);
        assert.equal(usage().used_points, 0);
        assert.equal(usage().reserved_points, 0);
    },
);

scenario(
    "Given a slow image on a Streamable HTTP connection, When an agent disconnects after a heartbeat, Then in-flight work stops and no image is recorded",
    async (t, clock) => {
        const { url, key, waiting, cancelled, usage } = await setup(t);
        const abort = new AbortController();
        const response = fetch(url, {
            signal: AbortSignal.any([t.signal, abort.signal]),
            method: "POST",
            headers: {
                authorization: "Bearer " + key,
                accept: "application/json, text/event-stream",
                "content-type": "application/json",
                "mcp-protocol-version": "2025-11-25",
            },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: "generate_image", arguments: { prompt: "wait" } },
            }),
        });
        await waiting;
        await clock.tickAsync(15_000);
        const res = await response;
        assert.equal(res.status, 200);
        const reader = res.body?.getReader();
        assert.ok(reader);
        const frame = await reader.read();
        assert.match(new TextDecoder().decode(frame.value), /^:/m);
        abort.abort();
        reader.releaseLock();
        await cancelled;
        assert.equal(usage().image_generation.count, 0);
    },
);

scenario(
    "Given points temporarily held by a preceding turn, When a remote image arrives before settlement, Then it waits for admission and settles only once",
    async (t, clock) => {
        const { url, key, db, usage, waiting, blocked, release } = await setup(t);
        db.setLimits("trial", { points: 50, concurrency: 2 });
        const client = await connect(t, url, key);
        const prior = client.callTool({ name: "web_search", arguments: { query: "hold" } });
        await waiting;
        const image = client.callTool({ name: "generate_image", arguments: { prompt: "orange" } });
        await blocked;
        release();
        await prior;
        await clock.tickAsync(2000);
        const result = await image;
        assert.ok(!result.isError);
        assert.equal(usage().web_search.count, 1);
        assert.equal(usage().image_generation.count, 1);
        assert.equal(usage().pending, 0);
    },
);

scenario(
    "Given an image explicitly attached in Codex, When it is edited through MCP, Then the original bytes reach the edit and rotating the key disables the download",
    async (t) => {
        const { url, key, db, usage, identity } = await setup(t);
        const turn = await fetch(new URL("/v1/responses", url), {
            method: "POST",
            signal: t.signal,
            headers: {
                authorization: "Bearer " + key,
                "content-type": "application/json",
                "x-modelport-image-references": "v1",
            },
            body: JSON.stringify(attachmentTurn),
        });
        const attachment = (await turn.text()).match(/img_[0-9a-f]+/)?.[0];
        assert.ok(attachment);
        const client = await connect(t, url, key);
        const edited = await client.callTool({ name: "edit_image", arguments: { prompt: "green", image: attachment } });
        assert.ok(Array.isArray(edited.content) && edited.content[2]?.type === "text");
        const link = edited.content[2].text.match(/\((http:\/\/[^)]+)\)/)?.[1];
        assert.ok(link);
        db.manage({ action: "link", email: "trial@example.test", web: "sk-web-" + "3".repeat(64) });
        db.manage({ action: "disable", id: identity, web: "sk-web-" + "3".repeat(64), version: 1 });
        const blocked = await fetch(link, { signal: t.signal });
        await blocked.body?.cancel();
        assert.equal(blocked.status, 404);
        db.manage({ action: "enable", id: identity, web: "sk-web-" + "3".repeat(64), version: 2 });
        db.rotate("trial");
        const denied = await fetch(link, { signal: t.signal });
        await denied.body?.cancel();
        assert.equal(denied.status, 404);
        assert.equal(usage().image_generation.count, 1);
    },
);

scenario(
    "Given a completed image, When the trailing text hits the output limit, Then the tool returns the charged image and withholds filtered results",
    async (t) => {
        const { url, key, usage } = await setup(t);
        const client = await connect(t, url, key);
        const request = {
            name: "generate_image",
            arguments: { prompt: "truncated", request_id: "00000000-0000-4000-8000-000000000002" },
        };
        const result = await client.callTool(request);
        assert.equal(usage().image_generation.count, 1);
        assert.ok(!result.isError && Array.isArray(result.content));
        assert.deepEqual(result.content[1], { type: "image", data: picture, mimeType: "image/jpeg" });
        assert.ok((await client.callTool(request)).isError);
        assert.equal(usage().image_generation.count, 1);
        assert.equal(usage().pending, 0);
        assert.equal(usage().reserved_points, 0);
        const blocked = await client.callTool({ name: "generate_image", arguments: { prompt: "filtered" } });
        assert.ok(
            blocked.isError &&
                Array.isArray(blocked.content) &&
                blocked.content.length === 1 &&
                blocked.content[0]?.type === "text",
        );
    },
);

scenario(
    "Given an opted-in WebSocket turn, When the user attaches a picture, Then its reference can edit that file through the remote tool",
    async (t) => {
        const { url, key, usage } = await setup(t);
        const WS: typeof WebSocket = localRequire("ws");
        const socket = new WS("ws://" + url.host + "/v1/responses", {
            headers: { authorization: "Bearer " + key, "x-modelport-image-references": "v1" },
        });
        t.after(() => socket.terminate());
        await once(socket, "open");
        const message = once(socket, "message");
        socket.send(JSON.stringify({ type: "response.create", ...attachmentTurn }));
        const [frame] = await message;
        assert.ok(Buffer.isBuffer(frame));
        const reference = frame.toString().match(/img_[0-9a-f]{40}/)?.[0];
        assert.ok(reference);
        const client = await connect(t, url, key);
        const edited = await client.callTool({ name: "edit_image", arguments: { prompt: "green", image: reference } });
        assert.ok(!edited.isError && Array.isArray(edited.content));
        assert.deepEqual(edited.content[1], { type: "image", mimeType: "image/jpeg", data: picture });
        assert.equal(usage().image_generation.count, 1);
    },
);

scenario(
    "Given a search in progress, When the key is rotated before delivery, Then the result stays private and the completed search settles once",
    async (t) => {
        const { url, key, db, waiting, release, usage } = await setup(t);
        const client = await connect(t, url, key);
        const result = client.callTool({ name: "web_search", arguments: { query: "hold" } });
        await waiting;
        db.rotate("trial");
        release();
        const reply = await result;
        assert.equal(usage().web_search.count, 1);
        assert.equal(usage().pending, 0);
        assert.ok(reply.isError && Array.isArray(reply.content) && reply.content[0]?.type === "text");
        assert.match(reply.content[0].text, /access_denied/);
    },
);

scenario(
    "Given a remote image without upstream progress events, When rendering takes more than two minutes, Then the original arrives within the tool deadline and settles once",
    async (t, clock) => {
        const { url, key, usage, waiting, release } = await setup(t);
        const client = await connect(t, url, key);
        const drawing = client.callTool(
            { name: "generate_image", arguments: { prompt: "hold" } },
            { timeout: 300_000 },
        );
        await waiting;
        await clock.tickAsync(135_000);
        release();
        const result = await drawing;
        assert.ok(!result.isError && Array.isArray(result.content));
        assert.deepEqual(result.content[1], { type: "image", mimeType: "image/jpeg", data: picture });
        assert.equal(usage().image_generation.count, 1);
        assert.equal(usage().pending, 0);
        assert.equal(usage().reserved_points, 0);
    },
);

scenario(
    "Given an accepted generation with unknown usage, When the tool deadline expires, Then work stops and repeating the request cannot cause a second debit",
    async (t, clock) => {
        const { url, key, usage, waiting, cancelled } = await setup(t);
        const client = await connect(t, url, key);
        const draw = () =>
            client.callTool(
                {
                    name: "generate_image",
                    arguments: { prompt: "wait", request_id: "00000000-0000-4000-8000-000000000003" },
                },
                { timeout: 300_000 },
            );
        const pending = draw();
        await waiting;
        await clock.tickAsync(270_001);
        const result = await pending;
        assert.ok(result.isError && Array.isArray(result.content) && result.content[0]?.type === "text");
        assert.match(result.content[0].text, /timeout/);
        await cancelled;
        const retry = await draw();
        assert.ok(retry.isError && Array.isArray(retry.content) && retry.content[0]?.type === "text");
        assert.match(retry.content[0].text, /duplicate_request/);
        assert.equal(usage().pending, 1);
        assert.equal(usage().used_points, 0);
        assert.equal(usage().reserved_points, 0);
    },
);
