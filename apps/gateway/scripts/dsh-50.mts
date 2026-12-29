import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { localRequire as require } from "../src/dependencies.mts";
import { post } from "../src/direct.mts";
import { newToken, startGateway } from "../src/gateway.mts";
import type { Report } from "../src/http/server.mts";
import { dshPatch, loadModels } from "../src/models.mts";
import type { Run } from "./support/acceptance.mts";
import { expectValue } from "./support/acceptance.mts";

// Real requests, single-user local benchmark. Only synthetic inputs in a private DSH home.

const root = fileURLToPath(new URL("../", import.meta.url));
const node = join(homedir(), ".nvm/versions/node/v26.13.1/bin/node");
const entry = require.resolve("@deepseek-ai/dsh/lib/bin.js");
const spec = (await loadModels()).find((m) => m.id === "gpt-6-luna");
if (
    !spec ||
    typeof spec.reasoningEfforts !== "object" ||
    !spec.reasoningEfforts["low"] ||
    !existsSync(node) ||
    !existsSync(entry)
) {
    throw Error("Missing model or DSH");
}
const dir = mkdtempSync(join(root, ".local/bench50-"));
console.log("Results", dir);
const home = join(dir, "home"),
    work = join(dir, "work"),
    patch = join(dir, "local.yml");
for (const path of [home, work]) {
    mkdirSync(path, { mode: 0o700 });
}
const token = newToken();
const env = {
    HOME: home,
    PATH: dirname(node) + ":/usr/bin:/bin:/usr/sbin:/sbin",
    SHELL: "/bin/zsh",
    LANG: "en_US.UTF-8",
    DSH_HOME: home,
    DSH_GATEWAY_API_KEY: token,
};
function log(file: string, data: unknown) {
    appendFileSync(join(dir, file + ".jsonl"), JSON.stringify(data) + "\n", { mode: 0o600 });
}
let turn = 0,
    sid: string | undefined,
    kind = "",
    rows: Run[] = [],
    current: ChildProcess | undefined;
const monitor = {
    inFlight: new Map(),
    attach() {},
    report(row: Report) {
        const details = byId.get(row.id);
        byId.delete(row.id);
        const rec = { turn, kind, ...row, ...details };
        rows.push(rec);
        log("requests", rec);
        console.log(
            "request",
            turn,
            kind,
            row.outcome,
            row.error || "",
            row.ms + "ms",
            row.usage?.cached + "/" + row.usage?.input,
            "out",
            row.usage?.output,
            "calls",
            row.calls,
            details?.effort,
        );
    },
};
const byId = new Map();
const gateway = await startGateway({
    token,
    models: [{ ...spec, effort: "low" }],
    monitor,
    async send(req, signal, touch) {
        const row = [...monitor.inFlight.values()].find((r) => !byId.has(r.id));
        const info: {
            effort: string | undefined;
            maxGapMs: number;
            textDeltas: number;
            returnedModel?: string | undefined;
        } = { effort: req.body.reasoning?.effort, maxGapMs: 0, textDeltas: 0 };
        byId.set(row.id, info);
        let last = Date.now();
        const stream = await post(req, signal, () => {
            const t = Date.now();
            info.maxGapMs = Math.max(info.maxGapMs, t - last);
            last = t;
            touch();
        });
        return (async function* () {
            for await (const e of stream) {
                if (e.type === "response.output_text.delta") {
                    info.textDeltas++;
                }
                if (e.type === "response.completed") {
                    info.returnedModel = e.response?.model;
                }
                yield e;
            }
        })();
    },
});
writeFileSync(patch, dshPatch(gateway.models, gateway.url) + "    reasoningEffort: low\n");
const marker = () => "ref-" + randomBytes(4).toString("hex");
const project = marker(),
    tickets: string[] = [];
let longCount = 3200;
function task(n: number): [string, string, string] {
    if (n === 1) {
        return [
            "start",
            "We are testing a fictional stockroom. Remember our project ID " +
                project +
                ". Reply with just that ID. No tools.",
            project,
        ];
    }
    if ([3, 8, 13, 18, 23, 28, 33, 38, 43, 47].includes(n)) {
        const file = "batch-" + n + ".txt",
            ticket = marker();
        tickets.push(ticket);
        writeFileSync(join(work, file), ticket);
        return [
            "read",
            "Use the local read tool to read only " +
                file +
                " in the working directory. Return exactly the file contents without formatting. No other work.",
            ticket,
        ];
    }
    if ([4, 9, 14, 19, 24, 29, 34, 39, 44, 48].includes(n)) {
        return [
            "recall",
            "What was the last batch reference you just read? Only the reference. Do not call any tools.",
            expectValue(tickets.at(-1)),
        ];
    }
    if ([10, 20, 30, 40, 50].includes(n)) {
        return [
            "memory",
            "From memory, return only our initial project ID from the first turn. Do not call tools.",
            project,
        ];
    }
    if ([25, 45, 49].includes(n)) {
        const count = n === 25 ? 420 : n === 45 ? 650 : longCount;
        const first = 10000 + n * 1000 + 1;
        return [
            "long",
            "Generate the actual literal manifest as plain text. Write every five-digit decimal integer from " +
                first +
                " through " +
                (first + count - 1) +
                " inclusive, in ascending order, separated by spaces. This is a streaming test requiring all " +
                count +
                " numbers in your answer. No code, ellipses, commentary, or tools. Start with the first number and continue until the last one.",
            Array.from({ length: count }, (_, i) => String(first + i)).join(" "),
        ];
    }
    const a = 15 + 2 * n,
        b = 3 + (n % 9);
    const tasks: [string, string, string][] = [
        [
            "math",
            "Shipment " +
                n +
                " has " +
                a +
                " units and " +
                b +
                " are sold. Return only the remaining quantity. No tools.",
            String(a - b),
        ],
        [
            "format",
            "Format shipment " + n + " as BOX-NNN using three digits zero padded. Output only the code. No tools.",
            "BOX-" + String(n).padStart(3, "0"),
        ],
        [
            "sort",
            "Sort the batch quantities " +
                a +
                ", " +
                b +
                ", 14 ascending. Just three comma-separated numbers without spaces. No tools.",
            b + ",14," + a,
        ],
        [
            "count",
            "Two new batches contain " + a + " and " + b + " items respectively. Reply with just their sum. No tools.",
            String(a + b),
        ],
        [
            "extract",
            'In the record "batch=' +
                n +
                "; bin=K" +
                a +
                "; size=" +
                b +
                '", what is the bin? Only its value, no tools.',
            "K" + a,
        ],
    ];
    return expectValue(tasks[n % 5]);
}
const timer = setInterval(() => {
    for (const r of monitor.inFlight.values()) {
        console.log("live", turn, "elapsed", Math.round((Date.now() - r.started) / 1000), "s events", r.events);
    }
}, 15000);
const stop = () => {
    current?.kill("SIGTERM");
    process.exitCode = 1;
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
try {
    for (turn = 1; turn <= 50 && !process.exitCode; turn++) {
        const [type, prompt, expected] = task(turn);
        kind = type;
        const start = Date.now(),
            offset = rows.length;
        const args = [
            entry,
            "headless",
            "--patch",
            patch,
            "--json",
            "--permission-mode",
            "read-only",
            "--approval-policy",
            "never",
            ...(sid ? ["--session-id", sid] : []),
            prompt,
        ];
        current = spawn(node, args, { cwd: work, env, stdio: ["ignore", "pipe", "pipe"], timeout: 600000 });
        let out = "",
            err = "";
        current.stdout?.on("data", (c) => (out += c));
        current.stderr?.on("data", (c) => (err += c));
        const [exit, signal] = await once(current, "close");
        current = undefined;
        const events = out
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l));
        const final = events.findLast((e) => e.type === "final");
        const text = final?.text?.trim() ?? "";
        const batch = rows.slice(offset);
        const completed =
            exit === 0 &&
            final?.reason?.kind === "completed" &&
            !!final?.sessionId &&
            (!sid || final.sessionId === sid);
        const exact = text.replace(/\s+/g, " ") === expected;
        const result = {
            turn,
            kind,
            completed,
            exit,
            signal,
            exact,
            ms: Date.now() - start,
            requests: batch.length,
            calls: batch.reduce((s, r) => s + r.calls, 0),
            events: events.map((e) => e.type).filter((x, i, a) => a.indexOf(x) === i),
            retryEvidence: /\bretrying\b/i.test(err),
        };
        if (kind === "long") {
            const nums = text.match(/\b\d{5}\b/g) ?? [],
                needed = expected.split(" ");
            Object.assign(result, {
                values: nums.length,
                expectedCount: needed.length,
                sequence: nums.join(" ") === expected,
                chars: text.length,
            });
            if (turn !== 49 && nums.length >= 300) {
                const big = batch.findLast((r) => (r.textDeltas ?? 0) > 200);
                if (big) {
                    longCount = Math.max(
                        1800,
                        Math.min(5000, Math.ceil((nums.length * 143000) / (big.ms - (big.firstMs ?? 0)) / 100) * 100),
                    );
                }
            }
        }
        log("turns", result);
        console.log(
            "turn",
            turn,
            completed ? "completed" : "failed",
            exact ? "exact" : "mismatch",
            kind === "long" ? JSON.stringify(result) : "",
        );
        if (!completed) {
            console.log("failure", exit, signal, final?.reason?.kind, err.replaceAll(token, "[redacted]").slice(-250));
            if (!sid || batch.some((r) => ["401", "403", "429"].includes(r.outcome)) || !batch.length) {
                throw Error("Cannot continue");
            }
        }
        sid ??= final.sessionId;
        if (kind === "read") {
            rmSync(join(work, "batch-" + turn + ".txt"));
        }
    }
} finally {
    clearInterval(timer);
    gateway.close();
}
