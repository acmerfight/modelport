import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { localRequire as require } from "../src/dependencies.mts";
import type { Report } from "../src/http/server.mts";
import { dshPatch } from "../src/models.mts";
import { sharedGateway } from "../src/shared.mts";
import type { MediaTurn } from "./media-acceptance.mts";
import { mediaAcceptance } from "./media-acceptance.mts";

// Real DSH against the persistent local owner endpoint. Keep sessions disposable.

process.umask(0o077);
const gw = await sharedGateway(),
    model = "gpt-6.3-astra",
    log = ".local/requests.jsonl";
const argv0 = join(homedir(), ".nvm/versions/node/v26.13.1/bin/node");
const script = require.resolve("@deepseek-ai/dsh/lib/bin.js");
const work = mkdtempSync(resolve(".local/dsh-media-"));
const patch = join(work, "test.yaml"),
    rows: Report[] = [],
    turns: MediaTurn[] = [];
let sid: string | undefined;
async function run(prompt: string) {
    const offset = statSync(log).size;
    const { stdout } = await promisify(execFile)(
        argv0,
        [
            script,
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
        ],
        {
            cwd: work,
            timeout: 150000,
            maxBuffer: 4 * 1024 * 1024,
            env: {
                PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
                SHELL: "/bin/zsh",
                LANG: "en_US.UTF-8",
                HOME: work,
                DSH_HOME: work,
                DSH_GATEWAY_API_KEY: gw.token,
            },
        },
    );
    const final = stdout
        .trim()
        .split("\n")
        .map((x) => JSON.parse(x))
        .find((e) => e.type === "final");
    assert.ok(final?.sessionId && (!sid || final.sessionId === sid) && final.reason.kind === "completed");
    sid = final.sessionId;
    const buf = Buffer.alloc(statSync(log).size - offset),
        fd = openSync(log, "r");
    try {
        readSync(fd, buf, 0, buf.length, offset);
    } finally {
        closeSync(fd);
    }
    for (const row of buf
        .toString()
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((s) => JSON.parse(s))) {
        if (row.client === "dsh" && row.endpoint === "/v1/responses" && row.media) {
            assert.equal(row.model, model);
            assert.equal(row.usageState, "reported");
            assert.equal(row.effort, "low");
            rows.push(row);
        }
    }
    return { text: final.text, ok: true };
}
try {
    writeFileSync(patch, dshPatch(gw.models, gw.url, model, "low", 32768));
    await mediaAcceptance({
        gw,
        token: gw.token,
        work,
        rows,
        run,
        stage: () => {},
        log: (_, t) => turns.push(t),
    });
    assert.ok((turns[3]?.calls ?? 0) > 0 && rows.some((r) => r.toolResults > 0));
    assert.equal(new Set(rows.map((r) => r.session)).size, 1);
    const usage = Object.fromEntries(
        (["input", "cached", "output"] as const).map((k) => [k, rows.reduce((v, r) => v + (r.usage?.[k] ?? 0), 0)]),
    );
    const result = {
        model,
        effort: "low",
        base: gw.url,
        turns,
        requests: rows.length,
        usage,
        cache_pct: Math.round(((usage["cached"] ?? 0) * 10000) / (usage["input"] ?? 0)) / 100,
    };
    console.log(result.requests, result.usage, result.cache_pct);
    writeFileSync(
        process.argv.includes("--review")
            ? process.argv.includes("--fair")
                ? "audit-results/fair/dsh-fixed.json"
                : "audit-results/full-review/dsh-fixed.json"
            : "audit-results/media-v2/dsh-fixed.json",
        JSON.stringify(result, null, 2) + "\n",
    );
} finally {
    rmSync(work, { recursive: true, force: true });
}
