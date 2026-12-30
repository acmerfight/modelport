import type { ChildProcess } from "node:child_process";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
    appendFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    writeFileSync,
} from "node:fs";
import { createServer, request as proxyRequest } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import type { Server } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { executable } from "../../src/config/executable.ts";
import { portOf } from "../../src/contracts/network.ts";
import type { Item } from "../../src/contracts/wire.ts";
import { startLink } from "../../src/http/client-link.ts";
import type { Report } from "../../src/http/types.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { currentAccount, post } from "../../src/provider/direct.ts";
import { loadModels } from "../../src/provider/models.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import type { Run } from "../support/acceptance.ts";
import { expectValue } from "../support/acceptance.ts";
import { replies } from "../support/responses.ts";
import { mediaAcceptance } from "./media-acceptance.ts";
import manifest from "./vscode-acceptance/package.json" with { type: "json" };

// Isolated local clients and disposable monthly ledgers. No personal settings.

process.umask(0o077);
const client = process.argv[2] ?? "",
    mode = process.argv[3] || "probe",
    model = "gpt-6.3-astra";
if (
    !["opencode", "openclaw", "vscode"].includes(client) ||
    !["full", "probe", "vstest", "fault", "quota", "peer", "long-fault", "media", "media-v2"].includes(mode)
) {
    throw Error("Expected an acceptance client and mode");
}
const root = join(process.cwd(), ".local/four"),
    dir = mkdtempSync(join(root, client + "-")),
    home = join(dir, "home"),
    work = join(home, "work");
mkdirSync(work, { recursive: true });
const nodeDir = dirname(process.execPath);
const env: NodeJS.ProcessEnv = {
    HOME: home,
    PWD: work,
    PATH: nodeDir + ":/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8",
    SHELL: "/bin/zsh",
    NO_COLOR: "1",
    DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
    XDG_CONFIG_HOME: home + "/.config",
    XDG_DATA_HOME: home + "/.local/share",
    XDG_CACHE_HOME: home + "/.cache",
};
const monthly = await openMonthly(":memory:"),
    { id, key } = monthly.issue("test", "test@example.test");
const spec = (await loadModels()).find((x: { id: string }) => x.id === model);
if (!spec) {
    throw Error("Requested model is unavailable");
}
execFileSync("git", ["init", "-q"], { cwd: work, env, timeout: 30000 });
const json = (p: string, o: unknown) => writeFileSync(p, JSON.stringify(o, null, 2));
const log = (n: string, v: unknown) => appendFileSync(join(dir, n + ".jsonl"), JSON.stringify(v) + "\n");
const safe = (x: unknown) =>
    String(x)
        .replaceAll(key, "***")
        .replace(/sk-[a-zA-Z0-9-]{20,}/g, "***")
        .replaceAll(home, "~");
const peer = mode === "peer" ? (await once(process, "message", { signal: AbortSignal.timeout(120000) }))[0] : null;
if (peer && !/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(peer.url)) {
    throw Error("loopback only");
}
let turn = 0,
    kind = "init",
    cut = false,
    firstTextAt: number | undefined,
    activeKey = peer?.key ?? key;
const rows: Run[] = [],
    pending = new Map(),
    monitor = {
        inFlight: new Map(),
        attach() {},
        report(row: Report) {
            const r = { turn, kind, ...row, ...pending.get(row.id) };
            pending.delete(row.id);
            rows.push(r);
            log("requests", r);
            console.log(
                "req",
                turn,
                kind,
                row.outcome,
                row.error ?? "",
                row.effort,
                row.usage?.cached,
                row.usage?.input,
                row.calls,
                r.textMs,
            );
        },
    };
const gw = await startGateway({
    token: newToken(),
    monthly,
    models: [{ ...spec, effort: "low" }],
    expectedAccount: currentAccount(),
    monitor,
    async send(req, signal, touch, headers) {
        const r = [...monitor.inFlight.values()].find((x) => !pending.has(x.id));
        const stat: {
            textMs: number;
            deltas: number;
            maxGap: number;
            items: number;
            images?: number;
            returned?: string | undefined;
            compact?: boolean;
        } = { textMs: 0, deltas: 0, maxGap: 0, items: req.body.input.length };
        if (["media", "media-v2"].includes(mode)) {
            stat.images = JSON.stringify(req.body.input).match(/"type":"input_image"/g)?.length ?? 0;
        }
        pending.set(r.id, stat);
        if (req.body.model !== model || req.body.reasoning?.effort !== "low") {
            throw Error("effort mismatch");
        }
        let last = Date.now(),
            first: number | undefined;
        const stream = await post(
            req,
            signal,
            () => {
                const t = Date.now();
                stat.maxGap = Math.max(t - last, stat.maxGap);
                last = t;
                touch();
            },
            headers,
        );
        return (async function* () {
            for await (const e of stream) {
                if (e.type === "response.output_text.delta" && e.delta) {
                    first ??= Date.now();
                    stat.textMs = Date.now() - first;
                    stat.deltas++;
                }
                if (e.type === "response.completed") {
                    stat.returned = e.response?.model;
                    lastText =
                        e.response?.output
                            ?.flatMap((x: Item) => x.content ?? [])
                            .filter((c) => c.type === "output_text")
                            .map((c: { text?: string }) => c.text)
                            .join("") ?? "";
                }
                yield e;
            }
        })();
    },
});
const server = createServer(async (req, res) => {
    try {
        const chunks = [];
        for await (const c of req) {
            chunks.push(c);
        }
        const raw = Buffer.concat(chunks);
        if (req.headers.authorization !== "Bearer " + key && req.headers["x-api-key"] !== key) {
            console.log(
                "unauth",
                req.url?.split("?")[0] ?? "",
                req.headers.authorization?.length,
                req.headers["x-api-key"]?.length,
                Object.keys(req.headers).join(",").slice(0, 175),
            );
            res.writeHead(401);
            res.end();
            return;
        }
        const b = raw.length ? JSON.parse(raw.toString()) : {};
        log("inbound", {
            ...(["media", "media-v2"].includes(mode)
                ? { images: raw.toString().match(/"type":"image_url"/g)?.length ?? 0 }
                : {}),
            turn,
            kind,
            path: (req.url?.split("?")[0] ?? "").replace(/streams\/.+/, "streams/:id"),
            fields: Object.keys(b),
            effort: b.reasoning?.effort ?? b.reasoning_effort,
            model: b.model,
            temperature: b.temperature,
            stream: b.stream,
            limit: b.max_tokens ?? b.max_output_tokens,
            tools: b.tools?.length,
        });
        const headers = {
            ...req.headers,
            host: new URL(peer?.url ?? gw.url).host,
            authorization: "Bearer " + activeKey,
        };
        const target = new URL(req.url ?? "", peer?.url ?? gw.url);
        if (target.origin !== new URL(peer?.url ?? gw.url).origin || !target.pathname.startsWith("/v1/")) {
            res.writeHead(404);
            res.end();
            return;
        }
        const call = proxyRequest(
            target,
            { headers, method: req.method, signal: AbortSignal.timeout(500000) },
            (up) => {
                res.writeHead(up.statusCode ?? 502, up.headers);
                up.on("data", (buf) => {
                    if ((up.statusCode ?? 502) >= 400) {
                        console.log("error", safe(buf).slice(0, 220));
                    }
                    res.write(buf);
                    if (cut && up.statusCode === 200 && /output_text.delta|"content":"[^"]/.test(buf.toString())) {
                        firstTextAt ??= Date.now();
                        const elapsed = Date.now() - firstTextAt;
                        if (mode === "long-fault" && elapsed < 122000) {
                            return;
                        }
                        cut = false;
                        log("disconnect", { turn, elapsed });
                        console.log("DROP", turn, elapsed);
                        setTimeout(() => {
                            res.destroy();
                            up.destroy();
                        }, 25);
                    }
                });
                up.on("end", () => res.end());
                up.on("error", () => res.destroy());
            },
        );
        res.on("close", () => {
            if (!res.writableEnded) {
                call.destroy();
            }
        });
        call.on("error", () => res.destroy());
        call.end(raw);
    } catch (e) {
        if (!(e instanceof Error)) {
            throw e;
        }
        console.log("http", safe(e.message).slice(0, 80));
        res.destroy();
    }
});
async function listen(s: Server) {
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    return portOf(s);
}
const edge = "http://127.0.0.1:" + (await listen(server)) + "/v1";
const link =
    process.env["RECOVERY_LINK"] === "1"
        ? await startLink({
              base: edge,
              onEvent(e) {
                  log("link", { turn, kind, ...e });
                  if (e.type !== "end") {
                      console.log("link", turn, e.type, e["offset"]);
                  }
              },
          })
        : null;
const url = link?.url ?? edge;
const tmp = createServer(),
    port = await listen(tmp);
tmp.close();
const children = new Set<ChildProcess>();
function launch(bin: string, args: string[], bg: true, stdin?: string): ChildProcess;
function launch(
    bin: string,
    args: string[],
    bg?: false,
    stdin?: string,
): Promise<{ stdout: string; code: number | null }>;
function launch(bin: string, args: string[], bg = false, stdin?: string) {
    const p = spawn(bin, args, { cwd: work, env, stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"] });
    if (stdin) {
        p.stdin?.end(stdin + "\n");
    }
    children.add(p);
    p.on("close", () => children.delete(p));
    let stdout = "",
        stderr = "";
    p.stdout?.on("data", (b) => {
        stdout += b;
        if (bg) {
            appendFileSync(join(dir, "server.log"), safe(b));
        }
    });
    p.stderr?.on("data", (b) => {
        stderr += b;
        if (bg) {
            appendFileSync(join(dir, "server.log"), safe(b));
        }
    });
    if (bg) {
        return p;
    }
    return (async () => {
        const timer = setTimeout(() => p.kill(), mode === "fault" ? 75000 : 480000);
        const [code] = await once(p, "close");
        clearTimeout(timer);
        writeFileSync(join(dir, "out-" + turn + "-" + kind), safe(stdout));
        if (stderr) {
            writeFileSync(join(dir, "err-" + turn + "-" + kind), safe(stderr));
        }
        if (code) {
            console.log("exit", code, safe(stderr || stdout).slice(-320));
        }
        return { stdout, code };
    })();
}
const claw = join(root, "claw/node_modules/openclaw/openclaw.mjs");
let sid = "",
    send: (text: string) => Promise<string> = async () => {
        throw Error("No client");
    },
    compact: () => Promise<unknown> = async () => {
        throw Error("No client");
    },
    lastText = "";
const local = "http://127.0.0.1:" + port;
async function api(path: string, data?: object) {
    const r = await fetch(local + path, {
        headers: {
            "content-type": "application/json",
            authorization: "Basic " + Buffer.from("opencode:" + env["OPENCODE_SERVER_PASSWORD"]).toString("base64"),
        },
        ...(data ? { method: "POST", body: JSON.stringify(data) } : {}),
        signal: AbortSignal.timeout(mode === "fault" ? 75000 : 500000),
    });
    const raw = await r.text();
    if (!r.ok) {
        throw Error(safe(raw).slice(0, 340));
    }
    return JSON.parse(raw);
}
async function setup() {
    if (client === "opencode") {
        const oc = executable("opencode");
        // Optional offline dependency fixture. Never reuse user configs, session state or credentials.
        const seed = join(root, "opencode-deps");
        if (existsSync(join(seed, "package-lock.json"))) {
            const version = JSON.parse(readFileSync(join(oc, "../../package.json"), "utf8")).version;
            const installed = JSON.parse(
                readFileSync(join(seed, "node_modules/@opencode-ai/plugin/package.json"), "utf8"),
            );
            if (installed.version === version && installed.name === "@opencode-ai/plugin") {
                const dest = join(home, ".config/opencode");
                mkdirSync(dest, { recursive: true });
                for (const file of ["package.json", "package-lock.json", "node_modules"]) {
                    cpSync(join(seed, file), join(dest, file), { recursive: true });
                }
            }
        }
        Object.assign(env, {
            OPENCODE_DISABLE_FILETIME_CHECK: "1",
            OPENCODE_DISABLE_AUTOUPDATE: "1",
            OPENCODE_DISABLE_MODELS_FETCH: "1",
            OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
            OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
            OPENCODE_DISABLE_CLAUDE_CODE: "1",
        });
        const ref = { providerID: "bench", modelID: model };
        json(join(work, "opencode.json"), {
            lsp: false,
            snapshot: false,
            provider: {
                bench: {
                    npm: "@ai-sdk/openai-compatible",
                    name: "Local",
                    options: { baseURL: url, apiKey: "{env:BENCH_KEY}" },
                    models: {
                        [model]: {
                            name: "Astra",
                            reasoning: true,
                            tool_call: true,
                            ...(["media", "media-v2"].includes(mode)
                                ? { attachment: true, modalities: { input: ["text", "image"], output: ["text"] } }
                                : {}),
                            limit: { context: 272000, output: 32000 },
                        },
                    },
                },
            },
            model: "bench/" + model,
            small_model: "bench/" + model,
            enabled_providers: ["bench"],
            permission: {
                "*": "deny",
                read: "allow",
                edit: "allow",
                bash: { "*": "deny", "wc -c size.txt": "allow" },
            },
            agent: { title: { disable: true }, summary: { disable: true } },
        });
        env["BENCH_KEY"] = key;
        env["OPENCODE_SERVER_PASSWORD"] = randomBytes(24).toString("hex");
        const p = launch(oc, ["serve", "--port", String(port), "--hostname", "127.0.0.1"], true);
        for (let i = 0; i < 150; i++) {
            try {
                await api("/global/health");
                break;
            } catch {
                if (p.exitCode != null) {
                    throw Error("opencode startup");
                }
                await sleep(200);
            }
        }
        sid = (await api("/session", { title: "Acceptance" })).id;
        send = async (text) => {
            const out = await api("/session/" + sid + "/message", {
                model: ref,
                variant: "low",
                parts: [{ type: "text", text }],
            });
            json(join(dir, "out-" + turn + "-" + kind), out);
            if (out.info?.error) {
                console.log("oc error", safe(JSON.stringify(out.info.error)).slice(0, 230));
            }
            return out.parts
                .filter((x: { type: string }) => x.type === "text")
                .map((x: { text?: string }) => x.text)
                .join("");
        };
        compact = () => api("/session/" + sid + "/summarize", { ...ref, auto: false });
    } else if (client === "openclaw") {
        const conf = join(home, "openclaw.json");
        Object.assign(env, {
            OPENCLAW_CONFIG_PATH: conf,
            OPENCLAW_STATE_DIR: home + "/.openclaw",
            OPENCLAW_NO_RESPAWN: "1",
            OPENCLAW_SKIP_CHANNELS: "1",
            OPENCLAW_SKIP_CRON: "1",
            OPENCLAW_DISABLE_BONJOUR: "1",
            OPENCLAW_SKIP_CANVAS_HOST: "1",
            OPENCLAW_GATEWAY_TOKEN: randomBytes(32).toString("hex"),
        });
        json(conf, {
            gateway: {
                mode: "local",
                bind: "loopback",
                port,
                auth: { mode: "token" },
                controlUi: { enabled: false },
            },
            models: {
                mode: "replace",
                providers: {
                    bench: {
                        api: "openai-completions",
                        baseUrl: url,
                        apiKey: key,
                        models: [
                            {
                                id: model,
                                name: "Astra",
                                reasoning: true,
                                input: ["media", "media-v2"].includes(mode) ? ["text", "image"] : ["text"],
                                contextWindow: 272000,
                                maxTokens: 32000,
                            },
                        ],
                    },
                },
            },
            agents: {
                defaults: {
                    model: { primary: "bench/" + model },
                    workspace: work,
                    skipBootstrap: true,
                    thinkingDefault: "low",
                    heartbeat: { every: "0m" },
                    memorySearch: { enabled: false },
                },
            },
            tools: {
                allow: ["read", "write", "edit", "exec"],
                exec: { host: "gateway", security: "allowlist", ask: "off" },
                fs: { workspaceOnly: true },
            },
        });
        mkdirSync(expectValue(env["OPENCLAW_STATE_DIR"]), { recursive: true });
        json(join(expectValue(env["OPENCLAW_STATE_DIR"]), "exec-approvals.json"), {
            version: 1,
            agents: { main: { security: "allowlist", ask: "off", allowlist: [{ pattern: "/usr/bin/wc" }] } },
        });
        const p = launch("node", [claw, "gateway", "run"], true);
        const startup = AbortSignal.timeout(50000);
        for (;;) {
            startup.throwIfAborted();
            try {
                if (
                    (await fetch(local + "/healthz", { signal: AbortSignal.any([startup, AbortSignal.timeout(1000)]) }))
                        .ok
                ) {
                    break;
                }
            } catch {}
            if (p.exitCode != null) {
                throw Error("openclaw startup");
            }
            await sleep(250, undefined, { signal: startup });
        }
        sid = "agent:main:bench";
        send = async (text) => {
            const { stdout } = await launch("node", [
                claw,
                "agent",
                "--session-key",
                sid,
                "--thinking",
                "low",
                "--message",
                text,
                "--json",
                "--timeout",
                "420",
            ]);
            const out = JSON.parse(stdout.slice(stdout.indexOf("{")));
            return (out.result ?? out).payloads?.map((x: { text?: string }) => x.text).join("") ?? "";
        };
        compact = async () => {
            const { stdout } = await launch("node", [claw, "sessions", "compact", sid, "--json"]);
            return JSON.parse(stdout);
        };
    } else if (client === "vscode") {
        const cfg = join(home, "data/User");
        mkdirSync(cfg, { recursive: true });
        json(join(cfg, "settings.json"), {
            "telemetry.telemetryLevel": "off",
            "extensions.autoUpdate": false,
            "extensions.autoCheckUpdates": false,
            "update.mode": "none",
            "workbench.startupEditor": "none",
            "workbench.welcomePage.walkthroughs.openOnInstall": false,
            "chat.disableAIFeatures": false,
            "chat.agent.enabled": true,
            "chat.agentHost.byokModels.enabled": true,
            "chat.agentHost.defaultHarness": "local",
            "chat.tools.terminal.autoApprove": { "wc -c size.txt": true },
            "chat.tools.terminal.enableAutoApprove": true,
            "chat.editing.autoAcceptDelay": 1,
            "files.autoSave": "afterDelay",
            "files.autoSaveDelay": 250,
            "github.copilot.chat.localeOverride": "en",
            "chat.titleGeneration.enabled": false,
            "chat.agent.maxRequests": 8,
        });
        const apiType = process.argv[4] || "chat-completions";
        json(join(cfg, "chatLanguageModels.json"), [
            {
                name: "Local",
                vendor: "customendpoint",
                apiKey: key,
                apiType,
                models: [
                    {
                        id: model,
                        name: "Astra Low",
                        url: url + "/" + (apiType === "chat-completions" ? "chat/completions" : apiType),
                        apiType,
                        toolCalling: true,
                        vision: ["media", "media-v2"].includes(mode),
                        maxInputTokens: 272000,
                        maxOutputTokens: 32000,
                        statefulResponses: false,
                        requestHeaders: { Authorization: "Bearer " + key },
                    },
                ],
            },
        ]);
        // The extension host may run an Electron build without native TypeScript support.
        const extension = join(home, "acceptance-extension");
        mkdirSync(extension, { recursive: true });
        const source = readFileSync(new URL("./vscode-acceptance/extension.cts", import.meta.url), "utf8");
        writeFileSync(join(extension, "extension.cjs"), stripTypeScriptTypes(source));
        json(join(extension, "package.json"), { ...manifest, main: "./extension.cjs" });
        env["ACCEPTANCE_HOME"] = home;
        const bin = join(root, "vs/Visual Studio Code.app/Contents/MacOS/Code");
        const p = launch(
            bin,
            [
                "--use-inmemory-secretstorage",
                "--user-data-dir=" + join(home, "data"),
                "--extensions-dir=" + join(home, "extensions"),
                "--extensionDevelopmentPath=" + extension,
                "--extensionDevelopmentPath=" +
                    join(root, "vs/Visual Studio Code.app/Contents/Resources/app/extensions/copilot"),
                "--disable-workspace-trust",
                "--skip-welcome",
                "--skip-release-notes",
                "--new-window",
                work,
            ],
            true,
        );
        const contents = (f: string) => (existsSync(join(home, f)) ? readFileSync(join(home, f), "utf8") : "");
        for (let i = 0; i < 200; i++) {
            if (contents("client.log").includes('"ready":true')) {
                break;
            }
            if (contents("client.log").includes('"error"')) {
                throw Error("extension failed");
            }
            await sleep(400);
            if (p.exitCode != null) {
                throw Error("VS Code closed");
            }
        }
        let seq = 0;
        send = async (text) => {
            lastText = "";
            json(join(home, "job.json"), { n: ++seq, text });
            const start = Date.now();
            while (
                Date.now() - start <
                (["probe", "vstest"].includes(mode)
                    ? 65000
                    : mode === "fault"
                      ? 85000
                      : kind === "compact"
                        ? 95000
                        : 450000)
            ) {
                await sleep(200);
                const record = contents("result.jsonl").trim().split("\n").at(-1);
                if (record && JSON.parse(record).n === seq) {
                    const result = JSON.parse(record);
                    if (result.error || result.type) {
                        console.log("VS", safe(record).slice(0, 300));
                    }
                    await sleep(500);
                    if (result.error || result.type === "confirmation") {
                        return "";
                    }
                    const state = join(home, ".copilot/session-state");
                    if (existsSync(state)) {
                        for (const sub of readdirSync(state)) {
                            const eventsFile = join(state, sub, "events.jsonl");
                            if (!existsSync(eventsFile)) {
                                continue;
                            }
                            const messages = readFileSync(eventsFile, "utf8")
                                .trim()
                                .split("\n")
                                .map((line) => JSON.parse(line))
                                .filter((x) => x.type === "assistant.message");
                            if (messages.length) {
                                return messages.at(-1).data.content;
                            }
                        }
                    }
                    return lastText;
                }
            }
            throw Error("Copilot wait timeout");
        };
        compact = async () => {
            const n = rows.length;
            await send("/compact");
            return rows.length > n && rows.at(-1)?.outcome === "completed";
        };
    } else {
        throw Error("client");
    }
}
const code = () => randomBytes(5).toString("hex"),
    project = "LOT-" + code();
let ticket = "",
    count = 2800;
function task(n: number): [string, string, string] {
    if (n === 12) {
        writeFileSync(join(work, "edit.txt"), "before\n");
        const x = "EDIT-" + code();
        return [
            "write",
            "Only edit the existing file edit.txt in your working directory. Replace the entire contents with " +
                x +
                " and a newline. Use a file editing tool. Reply only with the new value.",
            x,
        ];
    }
    if (n === 16) {
        const nbytes = 1000 + parseInt(code().slice(0, 3), 16);
        writeFileSync(join(work, "size.txt"), "a".repeat(nbytes));
        return [
            "exec",
            "Run exactly this local command once: wc -c size.txt . Do not include the final period in the command. Return only the resulting integer. No other commands or tools.",
            String(nbytes),
        ];
    }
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
        if (n === 49 && rows.some((x) => (x.textMs ?? 0) > 120000 && x.outcome === "completed")) {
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
async function run50() {
    for (turn = 1; turn <= 50; turn++) {
        const [type, prompt, expected] = task(turn),
            start = Date.now(),
            offset = rows.length;
        if (turn === 26) {
            kind = "compact";
            try {
                const res = await compact();
                log("compact", {
                    ok:
                        res === true ||
                        (typeof res === "object" && res !== null && "compacted" in res && res.compacted === true),
                    info: safe(JSON.stringify(res)).slice(0, 125),
                });
                console.log("compact", safe(JSON.stringify(res)).slice(0, 140));
            } catch (e) {
                if (!(e instanceof Error)) {
                    throw e;
                }
                console.log("compact failure", safe(e.message).slice(0, 140));
            }
        }
        kind = type;
        let text = "";
        try {
            text = await send(prompt);
        } catch (e) {
            if (!(e instanceof Error)) {
                throw e;
            }
            console.log("client failure", safe(e.message).slice(0, 160));
        }
        await sleep(100);
        const batch = rows.slice(offset),
            main = batch.filter((x) => x.kind === kind),
            normalized = text.trim().replace(/\s+/g, " ");
        const exact = normalized === expected,
            verified = kind === "write" ? readFileSync(join(work, "edit.txt"), "utf8").trim() === expected : undefined;
        const entry = {
            turn,
            kind,
            ok: !!text && main.some((x) => x.outcome === "completed"),
            exact,
            verified,
            ms: Date.now() - start,
            requests: batch.length,
            chars: text.length,
            expected: expected.length,
            largest: Math.max(0, ...main.map((x) => x.textMs || 0)),
            calls: main.reduce((s, x) => s + x.calls, 0),
        };
        if (kind === "long") {
            Object.assign(entry, { numbers: (normalized.match(/\b\d{5}\b/g) ?? []).length });
        }
        log("turns", entry);
        console.log(
            "turn",
            turn,
            entry.ok,
            exact,
            entry.ms,
            entry.chars,
            entry.largest,
            exact ? "" : safe(text).slice(0, 85),
        );
        if (client === "vscode" && !entry.ok && (turn < 3 || !rows.slice(offset).length)) {
            throw Error("No Copilot output");
        }
        if (
            !entry.ok &&
            client !== "vscode" &&
            (!main.length || main.some((x) => ["401", "403", "429"].includes(x.outcome)) || turn < 3)
        ) {
            throw Error("client stalled");
        }
    }
}
async function faults() {
    const ask = async (k: string, prompt: string, expected: string) => {
        kind = k;
        turn++;
        const offset = rows.length,
            start = Date.now();
        let text = "",
            error: string | undefined;
        try {
            text = await send(prompt);
        } catch (e) {
            if (!(e instanceof Error)) {
                throw e;
            }
            error = safe(e.message).slice(0, 130);
        }
        await sleep(750);
        const batch = rows.slice(offset);
        const state = {
            kind,
            ms: Date.now() - start,
            ok: text.trim().replace(/\s+/g, " ") === expected,
            chars: text.length,
            error,
            outcomes: batch.map((r) => [r.outcome, r.error]),
            cut: kind === "drop" && !cut,
        };
        log("faults", state);
        console.log("fault", JSON.stringify(state).slice(0, 280));
    };
    const catalog = await fetch(url + "/models", {
        signal: AbortSignal.timeout(10000),
        headers: { authorization: "Bearer " + key },
    });
    console.log(
        "catalog",
        catalog.status,
        replies.models.parse(await catalog.json()).data.some((x: { id: string }) => x.id === model),
    );
    if (mode !== "quota") {
        await ask("before", "Remember the code DUNE-735831. Reply only with this code. No tools.", "DUNE-735831");
        cut = true;
        if (mode === "long-fault") {
            const [, prompt, expected] = task(46);
            await ask("drop", prompt, expected);
        } else {
            await ask(
                "drop",
                "Write every number 51001 through 51100 in ascending order separated by spaces. No tools and no other text.",
                Array.from({ length: 100 }, (_, i) => 51001 + i).join(" "),
            );
        }
        cut = false;
        await ask(
            "recover",
            "What code beginning with DUNE did I ask you to remember? Answer only with that code. No tools.",
            "DUNE-735831",
        );
    }
    if (mode === "long-fault") {
        return;
    }
    monthly.begin(id, "fixture", model);
    monthly.settle("fixture", { input: 0, cached: 0, output: 250000 });
    await ask("quota", "Reply only with TEST-QUOTA. No tools.", "TEST-QUOTA");
}
console.log(dir);
try {
    await setup();
    if (peer) {
        process.send?.({ ready: true });
        await once(process, "message", { signal: AbortSignal.timeout(120000) });
        kind = "parallel";
        turn = 1;
        const saved =
            (
                await send(
                    "Memorize the unique project reference " + peer.tag + ". Return only the reference. No tools.",
                )
            ).trim() === peer.tag;
        turn = 2;
        const recall =
            (await send("What was my project reference? Reply only with the exact reference. No tools.")).trim() ===
            peer.tag;
        process.send?.({ saved, recall });
        process.disconnect();
    } else if (["fault", "quota", "long-fault"].includes(mode)) {
        await faults();
    } else if (mode === "full") {
        await run50();
    } else if (mode === "media-v2") {
        await mediaAcceptance({
            gw,
            token: key,
            work,
            rows,
            run: send,
            stage: (n, k) => {
                turn = n;
                kind = k;
            },
            log,
        });
    } else if (mode === "media") {
        const assets = join(process.cwd(), "audit-results/multimodal");
        for (const name of ["card.png", "frame-1.png", "frame-3.png", "frame-5.png", "voice.wav", "clip.mp4"]) {
            writeFileSync(join(work, name), readFileSync(join(assets, name)));
        }
        const spoken = JSON.parse(readFileSync(join(assets, "transcript.json"), "utf8"))["clip-audio.wav"];
        for (const [label, prompt, expected] of [
            [
                "picture",
                "Read card.png as an image. Reply only with its printed code followed by the color and shape in English, all uppercase.",
                "KX-572 BLUE TRIANGLE",
            ],
            [
                "video",
                "Try to read clip.mp4 directly once. What are the three printed codes in time order? If the reader does not support video, just say UNSUPPORTED.",
                "PN-284 TM-639 JV-417",
            ],
            [
                "audio",
                "Try to read voice.wav directly once. Give the two spoken password words and the departure hour as a digit. If the reader does not support audio, just say UNSUPPORTED.",
                "SILVER MOUNTAIN 7",
            ],
            [
                "frames",
                "Read frame-1.png, frame-3.png and frame-5.png in that order as images. This is the audio transcript from the same clip: " +
                    spoken +
                    " Respond with only the three visible codes in order, then the two password words and departure hour as a digit, all uppercase separated by spaces.",
                "PN-284 TM-639 JV-417 SILVER MOUNTAIN 7",
            ],
        ] as const) {
            turn++;
            kind = label;
            const start = rows.length;
            let answer = "";
            try {
                answer = (
                    await send(prompt + " Use only the file reader, no commands, no other files or tools.")
                ).trim();
            } catch {
                answer = "CLIENT_ERROR";
            }
            const batch = rows.slice(start);
            const result = {
                kind,
                exact:
                    answer
                        .toUpperCase()
                        .replace(/[,;|*\s]+/g, " ")
                        .trim() === expected,
                unsupported: /UNSUPPORTED/i.test(answer),
                requests: batch.length,
                images: Math.max(0, ...batch.map((x) => x.images ?? 0)),
                outcomes: batch.map((x) => x.outcome),
                calls: batch.reduce((s, r) => s + r.calls, 0),
            };
            log("media", result);
            console.log("media", JSON.stringify(result), safe(answer).slice(0, 94));
        }
    } else if (mode === "vstest") {
        kind = "probe";
        turn = 1;
        console.log("VS output", safe(await send("Reply only with TEST-OK. No tools.")).slice(0, 90));
        await sleep(3000);
    } else {
        writeFileSync(join(work, "ticket.txt"), "TEST-123456789");
        for (turn = 1; turn <= 3; turn++) {
            kind = "probe";
            console.log(
                "result",
                safe(
                    await send(
                        [
                            "Remember ID BAT-0000000001. Reply only with it. No tools.",
                            "Use a read tool on ticket.txt and return only its contents.",
                            "Repeat the ID from turn one. No tools.",
                        ][turn - 1] ?? "",
                    ),
                ).slice(0, 115),
                !!sid,
            );
        }
        kind = "compact";
        console.log("compact", safe(JSON.stringify(await compact())).slice(0, 230));
        turn++;
        kind = "memory";
        console.log("after", (await send("Repeat the ID from turn one. No tools.")).trim() === "BAT-0000000001");
    }
} finally {
    json(join(dir, "ledger.json"), monthly.info(id));
    for (const p of children) {
        p.kill();
        setTimeout(() => {
            if (p.exitCode === null && p.signalCode === null) {
                p.kill("SIGKILL");
            }
        }, 5000).unref();
    }
    link?.close();
    server.closeAllConnections();
    server.close();
    gw.close();
    monthly.close();
}
