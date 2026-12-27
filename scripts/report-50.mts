import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Reconcile DSH's persisted model responses with gateway usage. No generation requests.

const dir = process.argv[2];
if (!dir) {
    throw Error("Pass the benchmark output directory");
}
const lines = (s: string) =>
    s
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
const read = (file: string) => lines(readFileSync(join(dir, file + ".jsonl"), "utf8"));
type RequestRow = {
    outcome: string;
    error?: string;
    ms: number;
    returnedModel?: string;
    effort?: string;
    session?: string;
    kind: string;
    calls: number;
    maxGapMs: number;
    turn: number;
    firstMs: number;
    usage: { input: number; output: number; cached: number; total: number };
    [k: string]: unknown;
};
const req: RequestRow[] = read("requests"),
    turns = read("turns");
const sessions = join(dir, "home", "sessions");
const files = readdirSync(sessions, { recursive: true, encoding: "utf8" }).filter((p) => p.endsWith(".jsonl.zstd"));
if (files.length !== 1) {
    throw Error("Expected one isolated DSH session");
}
const trace = lines(
    execFileSync("zstd", ["-dc", join(sessions, files[0] ?? "")], { encoding: "utf8", maxBuffer: 64000000 }),
);
const events = (type: string) => trace.filter((e) => e.type === type).map((e) => e.data);
const messages = events("assistant/message");
const used = new Set();
for (const { turn, usage: u } of messages) {
    const row = req.find(
        (r) =>
            !used.has(r) &&
            r.turn === turn &&
            r.usage?.total === u?.totalTokens &&
            r.usage.output === u.outputTokens &&
            r.usage.cached === (u.cacheReadTokens ?? 0) &&
            r.usage.input === u.inputTokens + (u.cacheReadTokens ?? 0),
    );
    if (row) {
        used.add(row);
    }
}
const main = req.filter((r) => used.has(r));
const other = req.filter((r) => !used.has(r));
function pct(a: number, b: number) {
    return b ? +((100 * a) / b).toFixed(3) : null;
}
function usage(list: RequestRow[]) {
    const known = list.filter((r) => r.usage?.cached != null);
    const sum = (key: "input" | "cached" | "output") => known.reduce((s, r) => s + r.usage[key], 0);
    const input = sum("input"),
        cached = sum("cached");
    return {
        requests: list.length,
        measured: known.length,
        hit: known.filter((r) => r.usage.cached > 0).length,
        input,
        cached,
        uncached: input - cached,
        output: sum("output"),
        pct: pct(cached, input),
    };
}
const first = main.map((r) => r.firstMs).sort((a, b) => a - b);
const q = (p: number) => first[Math.ceil(first.length * p) - 1];
const chunks = Array.from({ length: 5 }, (_, i) => ({
    rounds: i * 10 + 1 + "–" + (10 * i + 10),
    ...usage(main.filter((r) => Math.ceil(r.turn / 10) === i + 1)),
}));
const stats = {
    counts: {
        turns: turns.length,
        completed: turns.filter((t) => t.completed).length,
        exact: turns.filter((t) => t.exact).length,
        mismatch: turns.filter((t) => !t.exact).map((t) => t.turn),
        retriesInStderr: turns.filter((t) => t.retryEvidence).length,
        traceTurns: events("turn/end").filter((e) => e.reason.kind === "completed").length,
        toolCalls: events("tool/call").map((e) => e.name),
        toolResults: events("tool/result").filter((e) => e.message.isError === false).length,
        titles: events("session/title-llm-request").length,
        steps: events("step/start").length,
        messages: messages.length,
        matched: main.length,
        totalRequests: req.length,
        nonCompleted: req.filter((r) => r.outcome !== "completed").map((r) => [r.turn, r.outcome, r.error, r.ms]),
        other: other.map((r) => [r.turn, r.outcome, r.error]),
        retryOrErrorEvents: [...new Set(trace.map((e) => e.type).filter((t) => /retry|error|abort|fail/i.test(t)))],
    },
    model: [...new Set(main.map((r) => r.returnedModel))],
    effort: [...new Set(main.map((r) => r.effort))],
    sessions: new Set(main.map((r) => r.session)).size,
    all: usage(main),
    warm: usage(main.slice(1)),
    byTen: chunks,
    readTurns: usage(main.filter((r) => r.kind === "read")),
    afterRead: usage(main.filter((_r, i) => (main[i - 1]?.calls ?? 0) > 0)),
    long: turns
        .filter((t) => t.kind === "long")
        .map((t) => {
            const r = main.find((r) => r.turn === t.turn);
            return {
                turn: t.turn,
                values: t.values,
                expected: t.expectedCount,
                sequence: t.sequence,
                ms: r?.ms,
                output: r?.usage.output,
                maxGapMs: r?.maxGapMs,
            };
        }),
    firstMs: { p50: q(0.5), p95: q(0.95) },
    maxMs: Math.max(...main.map((r) => r.ms)),
    maxGapMs: Math.max(...main.map((r) => r.maxGapMs)),
    elapsedMs: turns.reduce((s, t) => s + t.ms, 0),
};
console.log(JSON.stringify(stats, null, 2));
if (turns.length === 50) {
    writeFileSync(join(dir, "summary.json"), JSON.stringify(stats, null, 2) + "\n", { mode: 0o600 });
    const csv = [
        "轮次,类型,完成,内容精确匹配,模型请求数,工具调用,输入token,缓存token,未缓存输入token,缓存占比,输出token,全轮耗时ms,最长单请求ms,最大上游间隔ms,其他请求状态",
    ];
    const rounds = [];
    for (const t of turns) {
        const rows = main.filter((r) => r.turn === t.turn),
            u = usage(rows);
        const maxMs = Math.max(0, ...rows.map((r) => r.ms));
        const maxGap = Math.max(0, ...rows.map((r) => r.maxGapMs));
        rounds.push({ turn: t.turn, kind: t.kind, exact: t.exact, ...u, maxMs, maxGap });
        csv.push(
            [
                t.turn,
                t.kind,
                t.completed,
                t.exact,
                rows.length,
                t.calls,
                u.input,
                u.cached,
                u.uncached,
                u.pct + "%",
                u.output,
                t.ms,
                maxMs,
                maxGap,
                other
                    .filter((r) => r.turn === t.turn)
                    .map((r) => r.error || r.outcome)
                    .join("|"),
            ].join(","),
        );
    }
    writeFileSync(join(dir, "rounds.csv"), "\ufeff" + csv.join("\r\n") + "\r\n", { mode: 0o600 });
    const template = readFileSync(new URL("./report-50.template.html", import.meta.url), "utf8");
    const data = JSON.stringify({ s: stats, rounds }).replaceAll("<", "\\u003c");
    writeFileSync(
        join(dir, "report.html"),
        template.replace("/*RUN_DATA*/null", () => data),
        { mode: 0o600 },
    );
}
