import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { localRequire as require } from "../../src/config/dependencies.ts";
import { portOf } from "../../src/contracts/network.ts";
import type { Item, ProviderEvent, Tool } from "../../src/contracts/wire.ts";
import { startGateway } from "../../src/main.ts";
import { replies } from "../support/responses.ts";

type ProbeBody = {
    input?: { type?: string }[];
    metadata?: { label?: string };
    previous_response_id?: string;
    reasoning_effort?: string;
    reasoning?: { effort?: string };
    prompt_cache_key?: string;
    response_format?: { type: string };
    text?: { format?: { type: string } };
    tools?: Tool[];
    [key: string]: unknown;
};

// Controlled test: only loopback traffic, invented keys, no user login or real models.
const { WebSocket, WebSocketServer }: typeof import("ws") = require("ws");

process.umask(0o077);
const root = fileURLToPath(new URL("../../.local/interop/", import.meta.url));
const model = process.env["MOCK_MODEL"] ?? "gpt-4o";
const token = "sk-test-" + randomBytes(20).toString("hex");
const env = {
    HOME: root + "fakehome",
    PATH: root + ".venv/bin:/usr/bin:/bin",
    LITELLM_LOCAL_MODEL_COST_MAP: "True",
    LITELLM_TELEMETRY: "False",
    NO_PROXY: "127.0.0.1,localhost",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    DO_NOT_TRACK: "1",
};
mkdirSync(env.HOME, { recursive: true });
const usage = {
    input_tokens: 2400,
    input_tokens_details: { cached_tokens: 2048 },
    output_tokens: 10,
    output_tokens_details: { reasoning_tokens: 3 },
    total_tokens: 2410,
};
const chatUsage = {
    prompt_tokens: 2400,
    prompt_tokens_details: { cached_tokens: 2048 },
    completion_tokens: 10,
    completion_tokens_details: { reasoning_tokens: 3 },
    total_tokens: 2410,
};
const ts = Math.floor(Date.now() / 1000);
const item = {
    id: "msg_a",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "OK", annotations: [] }],
};
const response = {
    id: "resp_a",
    object: "response",
    created_at: ts,
    model,
    status: "completed",
    output: [item],
    usage,
};
const compact = {
    id: "resp_cmp",
    object: "response.compaction",
    created_at: ts,
    output: [{ type: "compaction", id: "cmp_a", encrypted_content: "test" }],
    usage,
};
const message = { role: "assistant", content: "OK" };
const completion = {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: ts,
    model,
    choices: [{ index: 0, message, finish_reason: "stop" }],
    usage: chatUsage,
};
let mode = "",
    calls: { path: string | undefined; b: ProbeBody }[] = [];
function feed(chat: boolean) {
    if (chat) {
        return [
            {
                ...completion,
                object: "chat.completion.chunk",
                usage: null,
                choices: [{ index: 0, delta: message, finish_reason: null }],
            },
            ...(mode === "cut"
                ? []
                : [
                      {
                          ...completion,
                          object: "chat.completion.chunk",
                          usage: null,
                          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                      },
                      { ...completion, object: "chat.completion.chunk", choices: [] },
                  ]),
        ];
    }
    const start = {
        type: "response.created",
        response: { ...response, status: "in_progress", usage: null, output: [] },
    };
    return [
        start,
        {
            type: "response.output_item.added",
            output_index: 0,
            item: { ...item, content: [], status: "in_progress" },
        },
        { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: item.id, delta: "OK" },
        ...(mode === "cut"
            ? []
            : [
                  { type: "response.output_item.done", item, output_index: 0 },
                  { type: "response.completed", response },
              ]),
    ].map((e, i) => ({ ...e, sequence_number: i }));
}
const fake = createServer(async (req, res) => {
    const parts = [];
    for await (const c of req) {
        parts.push(c);
    }
    const b = JSON.parse(Buffer.concat(parts).toString() || "{}");
    calls.push({ path: req.url, b });
    const chat = req.url?.includes("/chat/completions") ?? false;
    if (["429", "400", "401"].includes(mode)) {
        res.writeHead(Number(mode), {
            "content-type": "application/json",
            ...(mode === "429" ? { "retry-after": "17" } : {}),
            "x-request-id": "fixture-upstream",
        });
        return res.end(
            JSON.stringify({
                error: {
                    type:
                        mode === "429"
                            ? "rate_limit_error"
                            : mode === "401"
                              ? "authentication_error"
                              : "invalid_request_error",
                    code: mode === "429" ? "rate_limit_exceeded" : mode === "401" ? "invalid_api_key" : "invalid_value",
                    message: "fixture error",
                    param: "input",
                },
            }),
        );
    }
    if (mode === "call" && b.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const output = [
            {
                id: "fc_A",
                type: "function_call",
                call_id: "call_A",
                name: "read",
                arguments: "{}",
                status: "completed",
            },
        ];
        return res.end(
            "data: " + JSON.stringify({ type: "response.completed", response: { ...response, output } }) + "\n\n",
        );
    }
    if (mode === "call") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(
            JSON.stringify(
                chat
                    ? {
                          ...completion,
                          choices: [
                              {
                                  index: 0,
                                  message: {
                                      role: "assistant",
                                      content: null,
                                      tool_calls: [
                                          {
                                              id: "call_A",
                                              type: "function",
                                              function: { name: "read", arguments: "{}" },
                                          },
                                      ],
                                  },
                                  finish_reason: "tool_calls",
                              },
                          ],
                      }
                    : {
                          ...response,
                          output: [
                              {
                                  id: "fc_A",
                                  type: "function_call",
                                  call_id: "call_A",
                                  name: "read",
                                  arguments: "{}",
                                  status: "completed",
                              },
                          ],
                      },
            ),
        );
    }
    if (b.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const e of b.input?.at?.(-1)?.type === "compaction_trigger"
            ? [{ type: "response.completed", response: { ...response, output: compact.output } }]
            : feed(chat)) {
            res.write(
                (chat ? "" : "event: " + ("type" in e ? e.type : "") + "\n") + "data: " + JSON.stringify(e) + "\n\n",
            );
        }
        return res.end(mode === "cut" ? "" : "data: [DONE]\n\n");
    }
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(chat ? completion : req.url?.includes("compact") ? compact : response));
});
async function bind(server: Server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return portOf(server);
}

const wsFake = new WebSocketServer({ server: fake });
wsFake.on("connection", (socket) =>
    socket.on("message", (raw) => {
        const b = JSON.parse(raw.toString());
        calls.push({ path: "WS", b });
        for (const e of feed(false)) {
            socket.send(JSON.stringify(e));
        }
    }),
);
async function probeSocket(peer: string, base: string) {
    mode = "ws";
    calls = [];
    const row: {
        peer: string;
        opened: boolean;
        completed: number;
        timeout?: boolean;
        error?: boolean;
        routes?: (string | undefined)[];
        replay?: boolean;
        previousId?: boolean;
    } = { peer, opened: false, completed: 0 };
    const socket = new WebSocket(base.replace("http:", "ws:") + "/responses", {
        headers: { authorization: "Bearer " + token },
        handshakeTimeout: 4000,
    });
    await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
            row.timeout = true;
            end();
        }, 8000);
        const end = () => {
            clearTimeout(timer);
            resolve();
        };
        const send = (previous_response_id?: string) =>
            socket.send(
                JSON.stringify({
                    type: "response.create",
                    model,
                    input: [
                        {
                            type: "message",
                            role: "user",
                            content: [{ type: "input_text", text: previous_response_id ? "second" : "first" }],
                        },
                    ],
                    previous_response_id,
                    stream: true,
                    store: false,
                }),
            );
        socket.on("open", () => {
            row.opened = true;
            send();
        });
        socket.on("close", end);
        socket.on("error", () => {
            row.error = true;
            end();
        });
        socket.on("message", (raw) => {
            let e: ProviderEvent;
            try {
                e = JSON.parse(raw.toString());
            } catch {
                return;
            }
            if (e.type === "response.completed") {
                row.completed++;
                if (row.completed === 1 && e.response?.id) {
                    send(e.response?.id);
                } else {
                    end();
                }
            }
            if (e.type === "error" || e.type === "response.failed") {
                row.error = true;
                end();
            }
        });
    });
    row.routes = calls.map((c) => c.path);
    row.replay = JSON.stringify(calls[1]?.b ?? {}).includes("first");
    row.previousId = !!calls[1]?.b.previous_response_id;
    socket.terminate();
    console.log(row);
    return row;
}
const upstream = "http://127.0.0.1:" + (await bind(fake)) + "/v1";
const own = await startGateway({
    token,
    sockets: true,
    models: [{ id: model, lite: false, levels: ["low"], effort: "low" }],
    async send(req, signal, touch, onHeaders) {
        const r = await fetch(upstream + "/responses", {
            method: "POST",
            headers: { "content-type": "application/json" },
            signal,
            body: JSON.stringify(req.body),
        });
        onHeaders(r.headers);
        if (!r.ok) {
            const { error } = replies.failure.parse(await r.json());
            throw Object.assign(Error(), { code: error.code, status: r.status });
        }
        const { events } = await import("../../src/contracts/events.ts");
        return events(r.body, touch);
    },
});
const kids: ChildProcess[] = [];
async function start(peer: string) {
    const s = createServer(),
        port = await bind(s);
    await new Promise((r) => s.close(r));
    const lite = peer === "lite";
    const config = lite
        ? `model_list:
  - model_name: ${model}
    litellm_params:
      model: openai/${model}
      api_base: ${upstream}
      api_key: sk-test-fixture
      max_retries: 0
litellm_settings:
  telemetry: false
  drop_params: false
  num_retries: 0
router_settings:
  num_retries: 0
  disable_cooldowns: true
general_settings:
  master_key: ${token}
`
        : `config-version: 8
server:
  host: "127.0.0.1"
  port: ${port}
management:
  disable-control-panel: true
access:
  api-keys: ["${token}"]
oauth:
  auth-dir: "${root}fakehome/auth"
routing:
  retry:
    request-retry: 0
requests:
  passthrough-headers: ${process.env["PASS_HEADERS"] === "1"}
api-keys:
  openai-compatibility:
    - name: fixture
      base-url: "${upstream}"
      support-prompt-cache-key: ${process.env["CLI_CACHE"] === "1"}
      disable-cooling: true
      request-retry: 0
      keys:
        - api-key: sk-test-fixture
          proxy-url: direct
      models:
        - name: "${model}"
          alias: "${model}"
`;
    const file = root + peer + ".yaml";
    writeFileSync(file, config);
    const log = openSync(root + peer + ".log", "w");
    const child = spawn(
        root + (lite ? ".venv/bin/litellm" : "cli-proxy"),
        lite ? ["--config", file, "--host", "127.0.0.1", "--port", String(port)] : ["-config", file, "-local-model"],
        { env, cwd: root, stdio: ["ignore", log, log] },
    );
    kids.push(child);
    closeSync(log);
    const base = "http://127.0.0.1:" + port + "/v1";
    for (let j = 0; j < 160; j++) {
        if (child.exitCode != null) {
            throw Error(peer + " failed startup");
        }
        try {
            const r = await fetch(base + "/models", {
                headers: { authorization: "Bearer " + token },
                signal: AbortSignal.timeout(1000),
            });
            if (r.ok) {
                return base;
            }
        } catch {}
        await delay(200);
    }
    throw Error(peer + " startup timeout");
}
const cases: Record<string, [string, object?]> = {
    401: ["chat/completions", {}],
    onlytemp: ["chat/completions", { temperature: 0 }],
    nativeeffort: ["chat/completions", { reasoning_effort: "low" }],
    strict: ["chat/completions", { metadata: { label: "demo" } }],
    ignored: ["chat/completions", { metadata: { label: "demo" } }],
    session: ["responses", {}],
    repeated: ["chat/completions", {}],
    rretain: ["responses", { prompt_cache_key: "probe", prompt_cache_retention: "24h" }],
    options: ["responses", { prompt_cache_options: { mode: "implicit" } }],
    reasoning: ["responses", { reasoning: { effort: "low" } }],
    call: [
        "responses",
        { tools: [{ type: "function", name: "read", parameters: { type: "object", properties: {} } }] },
    ],
    returned: [
        "responses",
        {
            input: [
                { type: "function_call", name: "read", call_id: "call_A", arguments: "{}" },
                { type: "function_call_output", call_id: "call_A", output: "OK" },
            ],
        },
    ],
    orphan: ["responses", { input: [{ type: "function_call_output", call_id: "absent", output: "missing" }] }],
    rcut: ["responses", { stream: true }],

    models: ["models"],
    model: ["models/" + model],
    auth: ["models"],
    simple: ["chat/completions", {}],
    temp: ["chat/completions", { temperature: 0, top_p: 1 }],
    cap: ["chat/completions", { max_completion_tokens: 42 }],
    schema: [
        "chat/completions",
        {
            response_format: {
                type: "json_schema",
                json_schema: {
                    name: "result",
                    strict: true,
                    schema: { type: "object", properties: {}, additionalProperties: false },
                },
            },
        },
    ],
    tool: [
        "chat/completions",
        {
            tools: [{ type: "function", function: { name: "read", parameters: { type: "object", properties: {} } } }],
            tool_choice: { type: "function", function: { name: "read" } },
        },
    ],
    cache: ["chat/completions", { prompt_cache_key: "probe" }],
    retain: ["chat/completions", { prompt_cache_key: "probe", prompt_cache_retention: "24h" }],
    typo: ["chat/completions", { fake_param: 123 }],
    stop: ["chat/completions", { stop: ["stop"] }],
    n: ["chat/completions", { n: 2 }],
    stream: ["chat/completions", { stream: true, stream_options: { include_usage: true } }],
    resp: ["responses", { prompt_cache_key: "probe", max_output_tokens: 42 }],
    prev: ["responses", { previous_response_id: "resp_missing" }],
    compact: ["responses/compact", {}],
    rstream: ["responses", { stream: true }],
    cut: ["chat/completions", { stream: true }],
    400: ["responses", {}],
    429: ["chat/completions", {}],
};
const rows = [];
async function probe(peer: string, base: string, name: string, [route, params]: [string, object?]) {
    mode = name === "rcut" ? "cut" : name;
    calls = [];
    const chat = route.startsWith("chat");
    const payload = params
        ? {
              model,
              ...(chat ? { messages: [{ role: "user", content: "Hello" }] } : { input: "Hello" }),
              ...params,
          }
        : undefined;
    const row: {
        peer: string;
        name: string;
        status?: number;
        failure?: string;
        trigger?: boolean;
        calls?: number;
        cached?: number;
        object?: string;
        err?: string;
        retry?: string;
        terminal?: boolean;
        done?: boolean;
    } = { peer, name };
    try {
        const res = await fetch(base + "/" + route, {
            method: payload ? "POST" : "GET",
            headers: {
                ...(name === "session" ? { "session-id": "probe" } : {}),
                ...(name === "strict" ? { "x-local-strict": "true" } : {}),
                authorization: "Bearer " + (name === "auth" ? "invalid" : token),
                "content-type": "application/json",
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(12000),
        });
        const raw = await res.text();
        const frames = raw
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:") && !l.includes("[DONE]"))
            .map((l) => {
                try {
                    return JSON.parse(l.slice(5));
                } catch {
                    return {};
                }
            });
        let d: {
            error?: unknown;
            usage?: unknown;
            output?: Item[];
            object?: string;
            choices?: unknown[];
        } = {};
        try {
            d = JSON.parse(raw);
        } catch {}
        const e =
            d.error ??
            frames.find((x) => x.error)?.error ??
            frames.find((x) => x.type === "error") ??
            frames.find((x) => x.response?.error)?.response?.error;
        const u =
            d.usage ?? frames.find((x) => x.usage)?.usage ?? frames.find((x) => x.response?.usage)?.response.usage;
        Object.assign(row, {
            omitted: res.headers.get("x-local-omitted-params"),
            types: frames.map((x) => x.type ?? (x.error ? "error" : (x.choices?.[0]?.finish_reason ?? "chunk"))),
            reply: d.output?.find((i) => i.type === "function_call")?.call_id,
            validCompact: d.output?.some((i) => i.type === "compaction" && !!i.encrypted_content),
            status: res.status,
            err: e?.code ?? e?.type,
            param: e?.param,
            errorFields: e ? Object.keys(e) : undefined,
            retry: res.headers.get("retry-after"),
            id: res.headers.has("x-request-id"),
            cached: u?.input_tokens_details?.cached_tokens ?? u?.prompt_tokens_details?.cached_tokens,
            object: d.object,
            done: raw.includes("[DONE]"),
            terminal: frames.some((x) => x.type === "response.completed" || x.choices?.[0]?.finish_reason),
            n: d.choices?.length,
            frames: frames.length,
        });
    } catch (e) {
        if (!(e instanceof Error)) {
            throw e;
        }
        row.failure = e.name;
    }
    const { path, b } = calls.at(-1) ?? {};
    if (b && name === "compact") {
        row.trigger = b.input?.at?.(-1)?.type === "compaction_trigger";
    }
    const paramsOut: Record<string, unknown> = {};
    if (b?.metadata?.label) {
        paramsOut["metadata"] = true;
    }
    for (const key of [
        "temperature",
        "top_p",
        "max_tokens",
        "max_completion_tokens",
        "max_output_tokens",
        "prompt_cache_retention",
        "prompt_cache_options",
        "fake_param",
        "stop",
        "n",
        "previous_response_id",
    ]) {
        if (b?.[key] != null) {
            paramsOut[key] = b[key];
        }
    }
    if (b?.reasoning_effort || b?.reasoning?.effort) {
        paramsOut["reasoning"] = b.reasoning_effort ?? b.reasoning?.effort;
    }
    if (name === "returned" && b) {
        paramsOut["hasRoundTrip"] = JSON.stringify(b).split("call_A").length === 3;
    }
    if (typeof b?.prompt_cache_key === "string" && b.prompt_cache_key) {
        paramsOut["cacheKey"] = b.prompt_cache_key === "probe" ? "original" : "derived";
    }
    if (b?.response_format || b?.text?.format) {
        paramsOut["format"] = b.response_format?.type ?? b.text?.format?.type;
    }
    if (b?.tools?.length) {
        paramsOut["tool"] = b.tools[0]?.function?.name ?? b.tools[0]?.name;
    }
    Object.assign(row, { calls: calls.length, path, paramsOut });
    rows.push(row);
    console.log(
        peer,
        name,
        row.status ?? row.failure,
        row.calls,
        row.cached ?? "-",
        row.object ?? row.err ?? "-",
        row.retry ?? "-",
        row.terminal,
        row.done,
    );
}
try {
    for (const peer of (process.env["PEERS"] ?? "local,cli,lite").split(",")) {
        const base = peer === "local" ? own.url : await start(peer);
        if (process.env["SOCKETS"] === "1") {
            rows.push(await probeSocket(peer, base));
            continue;
        }
        for (const [n, c] of Object.entries(cases).sort(
            (a, b) =>
                Number(a[0] === "429") - Number(b[0] === "429") || Number(a[0] === "401") - Number(b[0] === "401"),
        )) {
            await probe(peer, base, n, c);
        }
    }
} finally {
    writeFileSync(root + (process.env["RESULT"] ?? "comparison") + ".json", JSON.stringify(rows, null, 2));
    for (const proc of kids) {
        proc.kill("SIGTERM");
    }
    own.close();
    for (const ws of wsFake.clients) {
        ws.terminate();
    }
    wsFake.close();
    fake.close();
    fake.closeAllConnections();
}
