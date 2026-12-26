// Explicit live-client benchmark. Each test has its own ephemeral account-bound local listener.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { piProvider, piReadGuide, piReadTools, writeCatalog } from "../src/client-profiles.mjs";
import { localRequire as require } from "../src/dependencies.mjs";
import { currentAccount, post } from "../src/direct.mjs";
import { newToken, startGateway } from "../src/gateway.mjs";
import { dshPatch, loadModels } from "../src/models.mjs";
import { openMonthly } from "../src/monthly.mjs";
import { mediaAcceptance } from "./media-acceptance.mjs";

process.umask(0o077);
const root = process.cwd(),
    client = process.argv[2],
    model = "gpt-6.3-astra";
if (!["cli", "desktop", "dsh", "pi", "omp", "claude"].includes(client)) {
    throw Error("client required");
}
const multimodal = process.argv.includes("media-v2");
const ledger = multimodal ? await openMonthly(":memory:") : null;
const member = ledger?.issue("test");
const claudeProbe =
    client === "claude" && ["regular-probe", "legacy-probe", "legacy-default-probe"].includes(process.argv[3]);
const legacy = claudeProbe && process.argv[3].startsWith("legacy-");
const compactProbe = client === "pi" && process.argv[3] === "compact-probe";
const dir = mkdtempSync(join(root, ".local/fifty-" + client + "-")),
    work = join(dir, "work"),
    home = join(dir, "home");
for (const path of [home, work]) {
    mkdirSync(path);
}
console.log(dir);
const catalog = await loadModels();
const spec = catalog.find((x) => x.id === model);
if (!spec?.levels.includes("low")) {
    throw Error("missing model");
}
const token = member?.key ?? newToken(),
    env = {
        HOME: home,
        PATH: dirname(process.execPath) + ":/usr/bin:/bin:/usr/sbin:/sbin",
        LANG: "en_US.UTF-8",
        SHELL: "/bin/zsh",
        CODEX_HOME: home,
        DSH_HOME: home,
        PI_CODING_AGENT_DIR: home,
        BENCH_API_KEY: token,
        DSH_GATEWAY_API_KEY: token,
        PI_SKIP_VERSION_CHECK: "1",
    };
const write = (name, x) => appendFileSync(join(dir, name + ".jsonl"), JSON.stringify(x) + "\n");
const rows = [],
    pending = new Map();
let turn = 0,
    kind = "",
    sid,
    proc;
const monitor = {
    inFlight: new Map(),
    attach() {},
    report(row) {
        const rec = { turn, kind, ...row, ...pending.get(row.id) };
        pending.delete(row.id);
        rows.push(rec);
        write("requests", rec);
        console.log(
            "req",
            turn,
            kind,
            row.outcome,
            row.error ?? "",
            row.effort,
            row.ms,
            row.usage?.cached,
            row.usage?.input,
            row.calls,
            rec.textMs,
            rec.compact,
        );
    },
};
const gw = await startGateway({
    token: member ? newToken() : token,
    monthly: ledger,
    models: [{ ...spec, effort: "low" }],
    monitor,
    sockets: true,
    expectedAccount: currentAccount(),
    async send(req, signal, touch, headers) {
        const r = [...monitor.inFlight.values()].find((x) => !pending.has(x.id));
        const info = {
            textMs: 0,
            deltas: 0,
            maxGap: 0,
            compact: false,
            items: req.body.input.length,
            limit: req.body.max_output_tokens,
        };
        pending.set(r.id, info);
        if (req.body.model !== model || req.body.reasoning?.effort !== "low") {
            throw Error("effort mismatch");
        }
        let last = Date.now(),
            first;
        const stream = await post(
            req,
            signal,
            () => {
                const t = Date.now();
                info.maxGap = Math.max(t - last, info.maxGap);
                last = t;
                touch();
            },
            headers,
        );
        return (async function* () {
            for await (const e of stream) {
                if (e.type === "response.output_text.delta" && e.delta) {
                    first ??= Date.now();
                    info.textMs = Date.now() - first;
                    info.deltas++;
                }
                if (e.type === "response.completed") {
                    info.returned = e.response.model;
                    info.compact = e.response.output?.some((x) => x.type?.includes("compaction")) ?? false;
                }
                yield e;
            }
        })();
    },
});
const bin = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
const cfg =
    (client === "cli" || client === "desktop" ? writeCatalog(join(home, "catalog.json"), catalog) : "") +
    'model_provider = "bench"\nmodel = "' +
    model +
    '"\nmodel_reasoning_effort = "low"\napproval_policy = "never"\nsandbox_mode = "read-only"\nweb_search = "disabled"\n[model_providers.bench]\nname="Benchmark"\nbase_url="' +
    gw.url +
    '"\nwire_api="responses"\nenv_key="BENCH_API_KEY"\nrequest_max_retries=0\nstream_max_retries=0\nstream_idle_timeout_ms=300000\nsupports_websockets=' +
    (client === "desktop") +
    "\n";
writeFileSync(join(home, "config.toml"), cfg);
const path = join(home, "local.yml");
const patch = dshPatch(gw.models, gw.url, model, "low", 32768);
writeFileSync(path, patch);
writeFileSync(
    join(home, "models.json"),
    JSON.stringify({
        providers: {
            bench: piProvider(gw.url, spec),
        },
    }),
);
writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({
        retry: { enabled: false },
        compaction: { enabled: true, keepRecentTokens: compactProbe ? 90 : 400, reserveTokens: 16000 },
    }),
);
const code = () => randomBytes(5).toString("hex"),
    project = "LOT-" + code();
let ticket,
    count = 3400;
function task(n) {
    if (n === 1) {
        return [
            "start",
            "Our permanent project ID is " +
                project +
                ". Remember this ID even after context compaction. Reply only with the ID, no tools.",
            project,
        ];
    }
    if ([3, 8, 13, 18, 23, 28, 33, 38, 43, 47].includes(n)) {
        ticket = "REF-" + code();
        const name = "ticket" + n + ".txt";
        writeFileSync(join(work, name), ticket);
        return [
            "read",
            "Use a single local read-only tool to read only " +
                name +
                " in this directory. No changes. Reply only with the exact file contents.",
            ticket,
        ];
    }
    if ([4, 9, 14, 19, 24, 29, 34, 39, 44, 48].includes(n)) {
        return [
            "recall",
            "Repeat the ticket reference you just read from memory. Only the reference. No tools.",
            ticket,
        ];
    }
    if ([10, 20, 25, 26, 30, 40, 50].includes(n)) {
        return ["memory", "From memory give only the permanent project ID set in turn 1. No tools.", project];
    }
    if ([21, 46, 49].includes(n)) {
        const length = n === 21 ? 260 : n === 46 ? count : Math.min(7000, Math.ceil(count * 1.55));
        if (n === 49 && rows.some((x) => x.textMs > 120000 && x.outcome === "completed")) {
            return ["check", "Reply only STREAM-OK. No tools.", "STREAM-OK"];
        }
        const first = n === 21 ? 31001 : n === 46 ? 46001 : 61001;
        return [
            "long",
            "This is a literal streaming test. Write every five-digit decimal integer from " +
                first +
                " through " +
                (first + length - 1) +
                " inclusive ascending, separated by spaces. Include all " +
                length +
                " numbers, no ellipses, code, commentary, files or tools. Start with the first number and continue through the last.",
            Array.from({ length }, (_, i) => i + first).join(" "),
        ];
    }
    return n % 2
        ? [
              "math",
              "Batch " +
                  n +
                  " has " +
                  (13 * n + 9) +
                  " items, sell " +
                  n +
                  ". Reply only with the remaining number. No tools.",
              String(12 * n + 9),
          ]
        : [
              "format",
              "Format batch " + n + " as BOX-NNN using three zero-padded digits. Reply with the code only. No tools.",
              "BOX-" + String(n).padStart(3, "0"),
          ];
}
const redact = (s) => s.replaceAll(token, "[redacted]").slice(-480);
function launch(cmd, args) {
    proc = spawn(cmd, args, { env, cwd: work, stdio: ["pipe", "pipe", "pipe"] });
    if (["dsh", "cli"].includes(client)) {
        proc.stdin.end();
    }
    let err = "";
    proc.stderr.on("data", (c) => {
        err = (err + c).slice(-3000);
    });
    const lines = createInterface({ input: proc.stdout });
    lines.on("line", (l) => {
        try {
            const a = JSON.parse(l);
            onEvent(a);
        } catch (e) {
            console.log("parse", e.name);
        }
    });
    const close = once(proc, "close").then(([exit]) => {
        if (exit && exit !== null && exit !== 143) {
            console.log("exit", exit, redact(err));
        }
        if (waiter) {
            waiter.reject(Error("process closed"));
        }
        return exit;
    });
    return close;
}
let onEvent = () => {},
    waiter;
async function onceTurn(prompt) {
    const d = client === "dsh";
    if (d) {
        writeFileSync(
            path,
            patch +
                (turn === 26
                    ? "- id: compaction-basic\n  config:\n    thresholdRatio: 0.012\n    retainTokens: 320\n    maxTokens: 2048\n    compactionRetries: 0\n"
                    : ""),
        );
    }
    const args = d
        ? [
              require.resolve("@deepseek-ai/dsh/lib/bin.js"),
              "headless",
              "--patch",
              path,
              "--json",
              "--permission-mode",
              "read-only",
              "--approval-policy",
              "never",
              ...(sid ? ["--session-id", sid] : []),
              prompt,
          ]
        : [
              "exec",
              ...(sid ? ["resume"] : []),
              "--json",
              "--skip-git-repo-check",
              ...(turn === 26 ? ["-c", "model_auto_compact_token_limit=1000"] : []),
              ...(sid ? [sid] : []),
              prompt,
          ];
    let text = "",
        ok = false,
        events = [];
    onEvent = (a) => {
        events.push(a.item?.type ?? a.type);
        if (a.item?.type === "error") {
            console.log("client diagnostic", redact(a.item.message ?? ""));
        }
        if (a.type === "thread.started") {
            if (sid && sid !== a.thread_id) {
                throw Error("wrong thread");
            }
            sid = a.thread_id;
        }
        if (a.type === "item.completed" && a.item.type === "agent_message") {
            text = a.item.text;
        }
        if (a.type === "turn.completed") {
            ok = true;
        }
        if (a.type === "error" || a.type === "turn.failed") {
            console.log("event error", redact(a.message ?? a.error?.message ?? ""));
        }
        if (a.type === "final") {
            ok = a.reason?.kind === "completed" && (!sid || sid === a.sessionId);
            sid = a.sessionId;
            text = a.text ?? "";
            if (!ok) {
                console.log("final reason", redact(JSON.stringify(a.reason ?? {})));
            }
        }
    };
    const exit = await launch(d ? join(homedir(), ".nvm/versions/node/v26.13.1/bin/node") : "codex", args);
    return { ok: ok && exit === 0 && !!sid, text, events: [...new Set(events)] };
}
const ccArgs = [
    "--bare",
    "--model",
    model,
    "--effort",
    "low",
    "--tools",
    "Read",
    "--allowedTools",
    "Read",
    "--permission-mode",
    "dontAsk",
    "--strict-mcp-config",
    "-p",
    "--verbose",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
];
const ompDir = join(root, ".local/omp-test/node_modules");
const ompArgs = [
    join(ompDir, "@oh-my-pi/pi-coding-agent/dist/cli.js"),
    "--model",
    "bench/" + model,
    "--smol",
    "bench/" + model,
    "--thinking",
    "low",
    "--no-title",
    "--no-tools",
    "--tools=read,grep",
    "--no-context-files",
    "--no-skills",
    "--no-rules",
    "--no-extensions",
    "--mode",
    "rpc",
    "--no-ui",
];
if (client === "omp") {
    writeFileSync(
        join(home, "models.yml"),
        JSON.stringify({
            providers: {
                bench: {
                    baseUrl: gw.url,
                    api: "openai-responses",
                    apiKey: "BENCH_API_KEY",
                    authHeader: true,
                    models: [
                        {
                            id: model,
                            name: "Astra",
                            contextWindow: 272000,
                            maxTokens: 32768,
                            reasoning: true,
                            input: ["text"],
                        },
                    ],
                },
            },
        }),
    );
    writeFileSync(join(home, "config.yml"), "compaction:\n  keepRecentTokens: 400\n  reserveTokens: 16000\n");
}
async function claudeCode() {
    Object.assign(env, {
        ANTHROPIC_BASE_URL: gw.url.slice(0, -3),
        ANTHROPIC_API_KEY: token,
        CLAUDE_CONFIG_DIR: join(home, "cc"),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000",
        MAX_THINKING_TOKENS: "0",
        API_TIMEOUT_MS: "600000",
    });
    const binary = join(root, ".local/claude-test/node_modules/@anthropic-ai/claude-code-darwin-arm64/claude");
    let events = [],
        tools = 0,
        compactEvent = false;
    onEvent = (a) => {
        const tag = a.type + (a.subtype ? "/" + a.subtype : "");
        if (!events.includes(tag)) {
            events.push(tag);
        }
        if (a.type === "system" && a.subtype === "compact_boundary") {
            compactEvent = true;
        }
        if (a.type === "assistant") {
            tools += a.message?.content?.filter((c) => c.type === "tool_use").length ?? 0;
        }
        if (a.type === "result" && waiter) {
            const w = waiter;
            waiter = null;
            sid ??= a.session_id;
            console.log("cc", turn, a.subtype, a.is_error, tools, events.join(",").slice(0, 170));
            if (a.is_error) {
                console.log("cc error", redact(a.result || "").slice(0, 180));
            }
            w.resolve({
                text: a.result ?? "",
                ok: !a.is_error && a.session_id === sid && a.subtype === "success",
                events,
                tools,
                compactEvent,
            });
        }
    };
    const legacyArgs = [
        "--model",
        model,
        "--allowedTools",
        "Read",
        "--disallowedTools",
        "Bash,Edit,Write,WebSearch,WebFetch,Task,NotebookEdit",
        "--permission-mode",
        "default",
        "--strict-mcp-config",
        "-p",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
    ];
    if (legacy && process.argv[3] === "legacy-probe") {
        env.ANTHROPIC_CUSTOM_HEADERS = "X-Local-Param-Policy: compatible";
    }
    if (claudeProbe) {
        Object.assign(env, {
            ANTHROPIC_SMALL_FAST_MODEL: model,
            ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
            DISABLE_AUTOUPDATER: "1",
            ANTHROPIC_MODEL: model,
        });
    }
    launch(
        legacy ? "/opt/homebrew/bin/claude" : binary,
        legacy
            ? legacyArgs
            : claudeProbe || process.argv[3] === "regular"
              ? ["--setting-sources", "user", ...ccArgs.slice(1)]
              : ccArgs,
    );
    const run = (content) =>
        new Promise((resolve, reject) => {
            events = [];
            tools = 0;
            compactEvent = false;
            waiter = { resolve, reject };
            proc.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
        });
    return async (prompt) => {
        if (turn === (claudeProbe ? 5 : 26)) {
            kind = "compact";
            const result = await run(
                "/compact Keep the summary under 100 words. Preserve the permanent project ID and the latest reference exactly. Omit completed tasks, logs and examples.",
            );
            write("compact", { events: result.events, compactEvent: result.compactEvent, ok: result.ok });
            console.log("cc compact boundary", result.compactEvent, result.ok);
            kind = "memory";
        }
        return run(prompt);
    };
}

async function persistent() {
    const pi = client === "pi" || client === "omp";
    let id = 0,
        events = [],
        text = "",
        errors = [],
        compactEvent = false;
    const send = (o) => proc.stdin.write(JSON.stringify(o) + "\n");
    const rpc = (method, params = {}) =>
        new Promise((resolve, reject) => {
            waiter = { resolve, reject, method, id: ++id };
            send(pi ? { id: String(id), type: method, ...params } : { jsonrpc: "2.0", id, method, params });
        });
    function done(data) {
        const w = waiter;
        waiter = null;
        w?.resolve(data);
    }
    onEvent = (a) => {
        if (!waiter) {
            return;
        }
        if (pi) {
            if (a.type === "response" && a.success === false) {
                console.log("pi error", redact(a.error ?? ""));
                return waiter.reject(Error("pi response error"));
            }
            if (a.type === "response" && a.command === "compact") {
                console.log("compact", a.data?.tokensBefore, a.data?.estimatedTokensAfter);
                compactEvent = true;
                return done(a.data);
            }
            if (a.type === "message_end" && a.message?.role === "assistant") {
                text = a.message.content
                    .filter((c) => c.type === "text")
                    .map((c) => c.text)
                    .join("");
                if (a.message.stopReason === "error") {
                    errors.push("pi");
                    console.log("pi", redact(a.message.errorMessage ?? ""));
                }
            }
            if (!events.includes(a.type)) {
                events.push(a.type);
            }
            if (
                a.type === "agent_settled" ||
                (client === "omp" && a.type === "prompt_result" && a.id === String(waiter.id))
            ) {
                done({ ok: !a.aborted && !errors.length, text, events, compactEvent });
            }
            return;
        }
        if (a.error) {
            console.log("rpc error", redact(a.error.message));
            return waiter.reject(Error("rpc"));
        }
        if (a.id === waiter.id && a.result && ["initialize", "thread/start"].includes(waiter.method)) {
            return done(a.result);
        }
        if (a.method === "error") {
            errors.push(a.params.error?.codexErrorInfo);
            console.log("app error", redact(a.params.error?.message ?? ""));
        }
        if (a.method === "item/completed") {
            const item = a.params.item;
            events.push(item.type);
            if (item.type === "agentMessage") {
                text = item.text;
            }
            if (item.type === "contextCompaction") {
                compactEvent = true;
            }
        }
        if (a.method === "thread/compacted") {
            compactEvent = true;
        }
        if (a.method === "turn/completed") {
            done({ ok: a.params.turn.status === "completed", text, events, compactEvent, errors: errors.length });
        }
    };
    if (client === "omp") {
        launch(join(ompDir, "@oven/bun-darwin-aarch64/bin/bun"), ompArgs);
    } else if (pi) {
        launch(join(root, ".local/pi-test/node_modules/.bin/pi"), [
            "--mode",
            "rpc",
            "--provider",
            "bench",
            "--model",
            model,
            "--thinking",
            "low",
            "--tools",
            piReadTools,
            ...(compactProbe ? ["--append-system-prompt", piReadGuide] : []),
            "--no-extensions",
        ]);
    } else {
        launch(bin, ["app-server"]);
        await rpc("initialize", {
            clientInfo: { name: "modelport_check", title: "ModelPort verification", version: "1.0.0" },
            capabilities: { experimentalApi: true },
        });
        send({ jsonrpc: "2.0", method: "initialized", params: {} });
        const res = await rpc("thread/start", {
            model,
            modelProvider: "bench",
            cwd: work,
            approvalPolicy: "never",
            sandbox: "read-only",
            ephemeral: true,
        });
        if (res.modelProvider !== "bench") {
            throw Error("provider mismatch");
        }
        sid = res.thread.id;
    }
    return async (prompt) => {
        compactEvent = false;
        events = [];
        errors = [];
        if (turn === (compactProbe ? 10 : 26)) {
            kind = "compact";
            const comp = pi
                ? await rpc("compact", {
                      customInstructions: "Preserve the original permanent project ID and latest ticket exactly.",
                  })
                : await rpc("thread/compact/start", { threadId: sid });
            console.log("compact result", comp.ok, compactEvent, events);
            write("compact", {
                ok: comp.ok ?? true,
                compactEvent,
                events,
                before: comp.tokensBefore,
                after: comp.estimatedTokensAfter,
            });
            kind = "memory";
        }
        events = [];
        text = "";
        errors = [];
        return pi
            ? rpc("prompt", { message: prompt })
            : rpc("turn/start", {
                  threadId: sid,
                  input: [{ type: "text", text: prompt, text_elements: [] }],
                  effort: "low",
                  model,
              });
    };
}

const heartbeat = setInterval(() => {
    for (const r of monitor.inFlight.values()) {
        console.log("live", turn, Math.floor((Date.now() - r.started) / 1000), r.events, pending.get(r.id)?.textMs);
    }
}, 20000);
try {
    const run = ["dsh", "cli"].includes(client)
        ? onceTurn
        : client === "claude"
          ? await claudeCode()
          : await persistent();
    if (multimodal) {
        await mediaAcceptance({
            gw,
            token,
            work,
            rows,
            run,
            stage: (n, k) => {
                turn = n;
                kind = k;
            },
            log: write,
        });
    } else {
        for (
            turn = 1;
            turn <=
            (claudeProbe ? 5 : compactProbe ? 12 : client === "claude" && process.argv[4] === "compression" ? 27 : 50);
            turn++
        ) {
            const [type, prompt, expected] = task(turn);
            kind = type;
            const offset = rows.length,
                start = Date.now();
            const timer = setTimeout(() => proc?.kill(), 720000);
            let result;
            try {
                result = await run(prompt);
            } finally {
                clearTimeout(timer);
            }
            await sleep(60);
            const { text, ...meta } = result,
                batch = rows.slice(offset),
                normalized = text.trim().replace(/\s+/g, " ");
            const entry = {
                turn,
                kind,
                ...meta,
                exact: normalized === expected,
                ms: Date.now() - start,
                requests: batch.length,
                chars: text.length,
                expected: expected.length,
                largest: Math.max(0, ...batch.map((x) => x.textMs || 0)),
            };
            if (kind === "long") {
                entry.numbers = (normalized.match(/\b\d{5}\b/g) ?? []).length;
                if (turn === 21 && entry.largest > 1000) {
                    count = Math.max(2200, Math.min(5400, Math.ceil((260 * 158000) / entry.largest / 100) * 100));
                }
                if (turn === 46 && entry.largest > 1000 && entry.largest <= 120000) {
                    count = Math.max(count, Math.ceil((count * 100000) / entry.largest));
                }
            }
            write("turns", entry);
            console.log("turn", turn, entry.ok, entry.exact, entry.chars, entry.largest);
            if (!result.ok || !batch.length || batch.some((r) => ["401", "403", "429"].includes(r.outcome))) {
                throw Error("paused at " + turn);
            }
        }
    }
} finally {
    clearInterval(heartbeat);
    proc?.kill();
    if (ledger) {
        writeFileSync(join(dir, "ledger.json"), JSON.stringify(ledger.info(member.id)));
        ledger.close();
    }
    gw.close();
}
