import assert from "node:assert/strict";

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "@modelport/testing";
import { z } from "zod";
import { handle } from "../../src/worker/http/routes.ts";
import { modelPort } from "../../src/worker/provider/modelport.ts";
import { chatService } from "../../src/worker/service/chat.ts";
import { recoverDeliveries } from "../../src/worker/service/delivery.ts";
import { retrySuspensions } from "../../src/worker/service/suspensions.ts";
import { type Database, repository } from "../../src/worker/storage/repository.ts";

const manager = "mp-admin-" + "e".repeat(64);
export const first = "sk-month-" + "a".repeat(64),
    second = "sk-month-" + "b".repeat(64);
const replacement = "sk-month-" + "c".repeat(64);
export const password = "only-a-test-secret";
function database(t: TestContext): Database & {
    failReceipt: () => void;
    failCitations: () => void;
    restore: () => void;
    seedEffort: (owner: string, model: string, level: string) => void;
} {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const migrations = new URL("../../migrations/", import.meta.url);
    for (const name of readdirSync(migrations)
        .filter((name) => name.endsWith(".sql"))
        .sort()) {
        db.exec(readFileSync(new URL(name, migrations), "utf8"));
    }
    return {
        seedEffort(owner, model, level) {
            db.prepare("INSERT INTO model_efforts(owner,model,effort) VALUES(?,?,?)").run(owner, model, level);
        },
        failCitations: () =>
            db.exec(
                "CREATE TRIGGER unavailable BEFORE INSERT ON turn_citations BEGIN SELECT RAISE(ABORT,'unavailable'); END",
            ),
        failReceipt: () =>
            db.exec(
                "CREATE TRIGGER unavailable BEFORE INSERT ON delivery_receipts BEGIN SELECT RAISE(ABORT,'unavailable'); END",
            ),
        restore: () => db.exec("DROP TRIGGER unavailable"),
        async batch(statements) {
            db.exec("BEGIN");
            try {
                const results = [];
                for (const statement of statements) {
                    results.push(await statement.run());
                }
                db.exec("COMMIT");
                return results;
            } catch (error) {
                db.exec("ROLLBACK");
                throw error;
            }
        },
        prepare(sql) {
            const s = db.prepare(sql);
            let params: readonly (string | number)[] = [];
            return {
                bind(...args) {
                    params = args;
                    return this;
                },
                first() {
                    return Promise.resolve(s.get(...params) ?? null);
                },
                all() {
                    return Promise.resolve({ results: s.all(...params) });
                },
                run() {
                    return Promise.resolve({ meta: { changes: Number(s.run(...params).changes) } });
                },
            };
        },
    };
}
// 标题生成按网关的规则单独记账。确认后才扣，幂等键重复则拒绝。
class Titles {
    reply = "“Hangzhou trip budget”。";
    unavailable = false;
    pause: { hit: () => void; resume: Promise<void> } | undefined;
    readonly prompts: string[] = [];
    readonly operations = new Set<string>();
    readonly running = new Set<string>();
    readonly charged = new Map<string, number>();
}
class Gateway {
    private totals = new Map<string, number>();
    readonly holds = new Map<string, { reserved_points: number; available_points: number; pending_review: number }>();
    private empty = new Set<string>();
    grants: string[] | undefined;
    efforts = ["low", "medium", "high"];
    capabilitiesAvailable = true;
    streamPause: { hit: () => void; resume: Promise<void> } | undefined;
    budget: "request_exceeds_balance" | "quota_reserved" | undefined;
    lostDisableReplies = 0;
    legacyKeyStatus = false;
    loseKeyReply = false;
    unavailableOnce = false;
    accessOffline = false;
    ready = false;
    private readonly results = new Map<string, readonly unknown[]>();
    requests = 0;
    interrupt = false;
    truncated = false;
    receiptsOffline = false;
    readonly delivered = new Set<string>();
    readonly titles = new Titles();
    replyBody: { readonly output: readonly unknown[]; readonly chunks: readonly string[] } | undefined;
    denyImages = false;
    exhausted = false;
    pause: { hit: () => void; resume: Promise<void> } | undefined;
    used(key: string) {
        return this.totals.get(key) ?? 0;
    }
    exhaust(key: string) {
        this.empty.add(key);
    }
    private readonly web = new Map<
        string,
        { id: number; key: string; active: boolean; api: boolean; keyVersion: number }
    >();
    private async title(r: Request, token: string) {
        const operation = token + "/" + r.headers.get("Idempotency-Key");
        if (this.titles.operations.has(operation)) {
            return new Response(null, { status: 409 });
        }
        if (this.titles.unavailable) {
            return new Response(null, { status: 400 });
        }
        this.titles.operations.add(operation);
        const attempt = r.headers.get("x-modelport-attempt");
        assert.ok(z.uuid().safeParse(attempt).success && attempt);
        const data = z
            .strictObject({
                model: z.literal("gpt-6-luna"),
                input: z.tuple([z.strictObject({ role: z.literal("user"), content: z.string() })]),
                stream: z.literal(true),
                store: z.literal(false),
                max_output_tokens: z.literal(1024),
                reasoning: z.strictObject({ effort: z.literal("low") }),
                instructions: z.string(),
                tools: z.tuple([]),
                parallel_tool_calls: z.literal(false),
                tool_choice: z.literal("auto"),
            })
            .parse(await r.json());
        this.titles.prompts.push(data.input[0].content);
        this.titles.running.add(attempt);
        this.titles.pause?.hit();
        await this.titles.pause?.resume;
        const output = [{ type: "message", content: [{ type: "output_text", text: this.titles.reply }] }];
        const end = { type: "response.completed", response: { status: "completed", output } };
        return new Response("data: " + JSON.stringify(end) + "\n\n", {
            headers: { "Content-Type": "text/event-stream" },
        });
    }
    async reply(r: Request) {
        const token = r.headers.get("Authorization")?.slice(7) ?? "";
        const path = new URL(r.url).pathname;
        if (path === "/v1/management/members" && token === manager) {
            const command = z
                .object({
                    action: z.string(),
                    web: z.string().regex(/^sk-web-[a-f0-9]{64}$/),
                    email: z.string().optional(),
                    api: z.boolean().optional(),
                    id: z.number().optional(),
                    version: z.int().positive().optional(),
                    versioned: z.boolean().optional(),
                    keyVersion: z.int().nonnegative().optional(),
                })
                .parse(await r.json());
            const user = this.web.get(command.web);
            if (command.action === "open" && !user) {
                const id = this.web.size + 1;
                const key = command.email === "bob@example.test" ? second : first;
                this.web.set(command.web, { id, key, active: true, api: command.api === true, keyVersion: 0 });
                return Response.json({ id, api: command.api, key: command.api ? key : undefined });
            }
            if (!user || command.id !== user.id) {
                return new Response(null, { status: 409 });
            }
            if (command.action === "disable" || command.action === "enable") {
                assert.ok(command.version);
                if (this.accessOffline) {
                    return new Response(null, { status: 503 });
                }
            }
            if (command.action === "disable") {
                if (this.unavailableOnce) {
                    this.unavailableOnce = false;
                    return new Response(null, { status: 503 });
                }
                user.active = false;
                if (this.lostDisableReplies > 0) {
                    this.lostDisableReplies--;
                    throw new Error("reply_lost");
                }
            }
            if (command.action === "enable") {
                user.active = true;
            }
            if (
                (command.action === "issue" && user.api) ||
                (command.keyVersion !== undefined && command.keyVersion !== user.keyVersion)
            ) {
                return new Response(null, { status: 409 });
            }
            const issuing = command.action === "rotate" || command.action === "issue";
            if (issuing || command.action === "revoke") {
                user.api = issuing;
                user.keyVersion++;
                if (this.loseKeyReply) {
                    this.loseKeyReply = false;
                    throw new Error("reply_lost");
                }
            }
            return Response.json({
                id: user.id,
                api: user.api,
                keyVersion: command.versioned && !this.legacyKeyStatus ? user.keyVersion : undefined,
                key: issuing ? replacement : undefined,
            });
        }
        const user = this.web.get(token) ?? [...this.web.values()].find((u) => u.api && u.key === token);
        if (!user?.active) {
            return new Response(null, { status: 401 });
        }
        if (path === "/v1/internal/delivery" && r.method === "GET") {
            const attempt = r.headers.get("X-ModelPort-Attempt");
            const output = this.results.get(token + "/" + attempt);
            if (!this.ready || !output) {
                return new Response(null, { status: 404 });
            }
            return Response.json({ status: "completed", output });
        }
        const key = user.key;
        if (path === "/v1/internal/delivery" && r.method === "PUT") {
            if (this.receiptsOffline) {
                return new Response(null, { status: 503 });
            }
            const attempt = r.headers.get("x-modelport-attempt");
            assert.ok(attempt);
            this.delivered.add(token + "/" + attempt);
            if (this.titles.running.delete(attempt)) {
                this.titles.charged.set(attempt, (this.titles.charged.get(attempt) ?? 0) + 1);
            }
            return new Response(null, { status: 204 });
        }
        if (path === "/v1/internal/delivery" && r.method === "DELETE") {
            this.titles.running.delete(r.headers.get("x-modelport-attempt") ?? "");
            return new Response(null, { status: 204 });
        }
        if (path === "/v1/capabilities") {
            return this.capabilitiesAvailable
                ? Response.json({
                      data: [
                          {
                              id: "test-model",
                              hosted_tools: ["web_search", "image_generation"],
                              input: ["text"],
                              reasoning_efforts: this.efforts,
                              default_effort: "medium",
                          },
                          {
                              id: "vision",
                              input: ["text", "image"],
                              reasoning_efforts: ["low", "high", "max", "ultra", "persistent"],
                              default_effort: "low",
                          },
                          { id: "unlisted", reasoning_efforts: ["high"], default_effort: "high" },
                      ],
                  })
                : new Response(null, { status: 404 });
        }
        if (path === "/v1/models") {
            return Response.json({
                data: (key === first ? ["test-model", "vision"] : ["test-model"]).map((id) => ({ id })),
            });
        }
        if (path === "/v1/usage") {
            this.pause?.hit();
            await this.pause?.resume;
            return Response.json({
                plan: "monthly",
                allowed_models: this.grants,
                status: this.exhausted ? "exhausted" : "active",
                included_points: 10,
                remaining_points: 10 - this.used(key),
                used_points: this.used(key),
                reserved_points: 0,
                ...this.holds.get(key),
                expires_at: "2026-02-28T00:00:00.000Z",
                default_model: "test-model",
                default_effort: "low",
            });
        }
        if (r.headers.get("Idempotency-Key")?.startsWith("title:")) {
            return this.title(r, token);
        }
        this.requests++;
        if (this.budget) {
            return Response.json(
                { error: { code: this.budget, message: "private-upstream" } },
                { status: this.budget === "quota_reserved" ? 429 : 402 },
            );
        }
        if (this.empty.has(key)) {
            return new Response("private-upstream", { status: 402 });
        }
        assert.equal(path, "/v1/internal/delivery");
        assert.ok(z.uuid().safeParse(r.headers.get("Idempotency-Key")).success);
        const data = z
            .strictObject({
                model: z.enum(["test-model", "vision"]),
                stream: z.literal(true),
                store: z.literal(false),
                include: z.array(z.literal("web_search_call.action.sources")).optional(),
                parallel_tool_calls: z.literal(false),
                instructions: z.string(),
                tools: z.array(
                    z.union([
                        z.strictObject({ type: z.literal("web_search"), external_web_access: z.literal(true) }),
                        z.strictObject({
                            type: z.literal("image_generation"),
                            quality: z.literal("low"),
                            size: z.literal("1024x1024"),
                            output_format: z.literal("jpeg"),
                        }),
                    ]),
                ),
                tool_choice: z.enum(["auto", "required"]),
                reasoning: z.object({ effort: z.enum(["low", "medium", "high", "max"]) }).optional(),
                input: z.array(
                    z.object({
                        role: z.enum(["assistant", "user"]),
                        content: z.union([
                            z.string(),
                            z.array(
                                z.union([
                                    z.object({ type: z.literal("input_text"), text: z.string() }),
                                    z.object({
                                        type: z.literal("input_image"),
                                        image_url: z.string().startsWith("data:image/jpeg;base64,"),
                                    }),
                                ]),
                            ),
                        ]),
                    }),
                ),
            })
            .parse(await r.json());
        if (this.denyImages && data.tools.some((t) => t.type === "image_generation")) {
            return Response.json({ error: { code: "request_exceeds_balance" } }, { status: 402 });
        }
        this.totals.set(key, this.used(key) + 1);
        const message = data.input[0]?.content;
        const latest = data.input.at(-1)?.content;
        if (latest === "read the original file again") {
            assert.equal(data.tools.length, 0);
            assert.deepEqual(
                data.input.map((item) => item.content),
                ["describe", "vision:orchid:1", latest],
            );
            assert.match(data.instructions, /earlier attachments are unavailable/i);
            assert.match(data.instructions, /reattach/i);
        }
        if (latest === "look at the files again") {
            assert.doesNotMatch(data.instructions, /attachments are unavailable/i);
            assert.ok(Array.isArray(message));
            assert.deepEqual(message.at(-1), { type: "input_text", text: "describe" });
        }
        const prompt = Array.isArray(latest) ? latest.at(-1) : undefined;
        const describe = prompt?.type === "input_text" && prompt.text === "describe drawing";
        const edit = prompt?.type === "input_text" && prompt.text === "recolor";
        if (describe || edit) {
            assert.ok(Array.isArray(latest));
            assert.ok(
                latest.some(
                    (part) =>
                        part.type === "input_image" &&
                        part.image_url === "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==",
                ),
            );
        }
        if (Array.isArray(latest) && !edit) {
            assert.equal(data.tools.length, 0);
        }
        const image = latest === "draw" || latest === "unsafe" || edit;
        const search = latest === "lookup";
        if (search || latest === "draw" || edit) {
            assert.equal(data.tool_choice, "required");
            assert.deepEqual(
                data.tools.map((v) => v.type),
                [search ? "web_search" : "image_generation"],
            );
        }
        if (latest === "unsafe") {
            assert.equal(data.tools.length, 2);
        }
        const content = image
            ? ""
            : describe
              ? "red crane"
              : search
                ? "[Beijing](https://example.org/beijing) [Shanghai](https://example.org/shanghai) ([example.org](https://example.org/shanghai)) [example.org](https://example.org/beijing) [other](https://evil.invalid/) [weather](https://example.org/beijing/?utm_source=chatgpt.com)"
                : Array.isArray(message)
                  ? data.model +
                    ":" +
                    (message.some((p) => p.type === "input_text" && p.text.includes("orchid")) ? "orchid" : "none") +
                    ":" +
                    message.filter((p) => p.type === "input_image").length
                  : data.model + ":" + (data.reasoning ? data.reasoning.effort + ":" : "") + message;
        const deltas = (this.replyBody?.chunks ?? [content])
            .map((delta) => "data: " + JSON.stringify({ type: "response.output_text.delta", delta }) + "\n\n")
            .join("");
        const annotations = search
            ? [
                  {
                      type: "url_citation",
                      url: "https://example.org/beijing",
                      title: "Beijing weather",
                      start_index: 1,
                      end_index: 8,
                  },
                  {
                      type: "url_citation",
                      url: "https://example.org/shanghai",
                      title: "Shanghai weather",
                      start_index: content.indexOf("Shanghai"),
                      end_index: content.indexOf("Shanghai") + 8,
                  },
                  {
                      type: "url_citation",
                      url: "https://example.org/beijing/?utm_source=chatgpt.com",
                      title: "Beijing weather",
                  },
                  { type: "url_citation", url: "javascript:alert(1)", title: "X" },
              ]
            : [];
        const output = this.replyBody?.output ?? [
            ...(search ? [{ type: "web_search_call", status: "completed" }] : []),
            ...(image
                ? [
                      {
                          type: "image_generation_call",
                          status: "completed",
                          result: latest === "unsafe" ? btoa("<svg/>") : "/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==",
                      },
                  ]
                : []),
            { type: "message", content: [{ type: "output_text", text: content, annotations }] },
        ];
        const attempt = r.headers.get("X-ModelPort-Attempt");
        if (attempt) {
            this.results.set(token + "/" + attempt, output);
        }
        const start = image
            ? 'data: {"type":"response.image_generation_call.generating"}\n\n'
            : search
              ? 'data: {"type":"response.web_search_call.searching"}\n\n'
              : "";
        const end =
            "data: " +
            JSON.stringify(
                this.truncated
                    ? {
                          type: "response.incomplete",
                          response: {
                              status: "incomplete",
                              incomplete_details: { reason: "max_output_tokens" },
                              output,
                          },
                      }
                    : { type: "response.completed", response: { status: "completed", output } },
            ) +
            "\n\ndata: [DONE]\n\n";
        const pause = this.streamPause;
        if (pause) {
            const encoder = new TextEncoder();
            return new Response(
                new ReadableStream({
                    async start(controller) {
                        controller.enqueue(
                            encoder.encode('data: {"type":"response.output_text.delta","delta":"intro"}\n\n'),
                        );
                        pause.hit();
                        await pause.resume;
                        controller.enqueue(encoder.encode(deltas + end));
                        controller.close();
                    },
                }),
                { headers: { "Content-Type": "text/event-stream" } },
            );
        }
        return new Response(start + deltas + (this.interrupt ? "" : end), {
            headers: { "Content-Type": "text/event-stream" },
        });
    }
}
export type Session = { readonly name: string; readonly cookie: string };
type Call = (
    s: Session | null,
    path: string,
    data?: object,
    extra?: Record<string, string>,
    method?: string,
    signal?: AbortSignal,
) => Promise<Response>;
export async function signIn(call: Call, name: string, pass: string) {
    const r = await call(null, "/login", {
        name: name === "admin" || name.includes("@") ? name : name + "@example.test",
        password: pass,
    });
    assert.equal(r.status, 200);
    const [cookie = "", ...attributes] = (r.headers.get("set-cookie") ?? "").split(/;\s*/);
    for (const flag of ["Secure", "HttpOnly", "SameSite=Strict", "Path=/"]) {
        assert.ok(attributes.includes(flag));
    }
    return { name: z.object({ name: z.string() }).parse(await r.json()).name, cookie, attributes };
}
export function setup(t: TestContext, management = manager) {
    const peer = new Gateway();
    const storage = database(t);
    const store = repository(storage);
    const port = modelPort("https://gateway.invalid/v1", (r) => peer.reply(r), management);
    const settings = { admin: password, secret: "z".repeat(40) };
    const api = chatService(store, port, settings, (task) => t.after(() => task));
    const call: Call = (s, path, data, extra = {}, method = data ? "POST" : "GET", signal) =>
        handle(
            new Request("https://chat.invalid/api" + path, {
                method,
                signal: signal ?? null,
                headers: {
                    "X-Chat": "1",
                    Origin: "https://chat.invalid",
                    "Content-Type": "application/json",
                    ...(s ? { Cookie: s.cookie, "X-Account": s.name } : {}),
                    ...extra,
                },
                body: data ? JSON.stringify(data) : null,
            }),
            api,
        );
    return {
        peer,
        storage,
        call,
        recover: () => recoverDeliveries(store, port, settings.secret),
        scheduled: (at: number) => retrySuspensions(store, port, settings.secret, at),
        direct: (key: string) =>
            peer.reply(
                new Request("https://gateway.invalid/v1/usage", {
                    headers: { Authorization: "Bearer " + key },
                }),
            ),
        admin: () => signIn(call, "admin", password),
        async create(owner: Session, name: string, key: string) {
            const email = name + "@example.test";
            const created = await call(owner, "/members", { email, verified: true, api: true });
            assert.equal(created.status, 201);
            const issued = z.object({ password: z.string(), key: z.string() }).parse(await created.json());
            assert.equal(issued.key, key);
            return { ...(await signIn(call, email, issued.password)), password: issued.password };
        },
    };
}
