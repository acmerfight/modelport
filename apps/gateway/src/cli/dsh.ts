import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { localRequire as require } from "../config/dependencies.ts";
import { GatewayError } from "../contracts/error.ts";
import { dshPatch } from "../provider/models.ts";
import { sharedGateway } from "./shared.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const entry = require.resolve("@deepseek-ai/dsh/lib/bin.js");
if (!existsSync(entry)) {
    throw new GatewayError("dsh_missing", "Install DSH first using the command in README.md");
}
const node = process.execPath;
const mode = process.argv[2] ?? "web";
if (!["web", "headless", "verify"].includes(mode)) {
    throw new GatewayError("invalid_command", "Use web, headless or verify");
}
const verify = mode === "verify";
const dir = mkdtempSync(join(tmpdir(), "dsh-local-"));
const work = verify ? join(dir, "work") : process.cwd();
const home = verify ? join(dir, "home") : join(root, ".local/dsh-home");
mkdirSync(home, { recursive: true, mode: 0o700 });
if (verify) {
    mkdirSync(work);
}
try {
    const gateway = await sharedGateway();
    const { token } = gateway;
    const patch = join(dir, "local.yml");
    writeFileSync(
        patch,
        dshPatch(
            gateway.models,
            gateway.url,
            verify ? "gpt-6.3-astra" : undefined,
            verify ? "low" : undefined,
            verify ? 2048 : undefined,
        ),
    );
    let args = process.argv.slice(3);
    const expected = "REF-" + randomBytes(5).toString("hex");
    if (verify) {
        writeFileSync(join(work, "ticket.txt"), expected);
        args = [
            "--json",
            "--permission-mode",
            "read-only",
            "--approval-policy",
            "never",
            'Call read with exactly the following JSON arguments. Then reply only with the returned file content. No other actions.\n{"file_path":"ticket.txt","offset":1,"limit":1}',
        ];
    }
    const profile = verify ? "headless" : mode;
    if (mode === "web") {
        if (args.some((a) => a === "--host" || a.startsWith("--host="))) {
            throw new GatewayError("invalid_listen_address", "DSH web is restricted to localhost");
        }
        args = ["--host", "127.0.0.1", ...args];
    }
    const env = {
        HOME: verify ? home : homedir(),
        SHELL: process.env["SHELL"] ?? "/bin/sh",
        PATH: dirname(node) + ":/usr/bin:/bin:/usr/sbin:/sbin",
        LANG: "en_US.UTF-8",
        DSH_HOME: home,
        DSH_GATEWAY_API_KEY: token,
    };
    async function run(args: string[]) {
        const child = spawn(node, [entry, profile, "--patch", patch, ...args], {
            cwd: work,
            env,
            stdio: verify ? ["ignore", "pipe", "pipe"] : "inherit",
            timeout: verify ? 600000 : undefined,
        });
        let out = "",
            err = "";
        if (verify) {
            child.stdout?.on("data", (c) => (out += c));
            child.stderr?.on("data", (c) => (err += c));
        }
        const stop = () => child.kill("SIGTERM");
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        const [code] = await once(child, "close");
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        if (!verify) {
            process.exitCode = code ?? 1;
            return;
        }
        const events = out
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
        const final = events.findLast((e) => e.type === "final");
        if (code !== 0 || final?.reason?.kind !== "completed") {
            const reason = final?.reason?.kind ?? "missing_final";
            const hint = JSON.stringify(final?.reason ?? {});
            const issue = /length|max[_ ]?(output[_ ]?)?tokens/i.test(hint)
                ? "output limit"
                : /timeout|idle/i.test(hint)
                  ? "timeout"
                  : /tool/i.test(hint)
                    ? "tool failure"
                    : reason;
            throw new GatewayError("dsh_failed", "DSH check stopped (" + issue + ", exit " + code + ")");
        }
        const reads = events.filter((e) => e.type === "tool_call" && e.tool === "read");
        if (reads.some((e) => e.input?.file_path !== "ticket.txt" && e.input?.file_path !== "./ticket.txt")) {
            throw new GatewayError("unexpected_file", "DSH read path did not match the requested file");
        }
        if (events.some((e) => e.type === "tool_result" && e.status === "error")) {
            throw new GatewayError("tool_failed", "DSH tool execution failed");
        }
        if (final.text.trim() !== expected || !final.sessionId) {
            throw new GatewayError("ticket_failed", "DSH ticket verification failed");
        }
        return {
            id: final.sessionId,
            tools: events.some((e) => e.type === "tool_call"),
            results: events.some((e) => e.type === "tool_result"),
        };
    }
    const first = await run(args);
    if (verify) {
        if (!first) {
            throw new GatewayError("no_result", "Missing DSH result");
        }
        const sessionId = first.id;
        if (!first.tools || !first.results) {
            throw new GatewayError("tool_failed", "No tool round trip found");
        }
        console.log("PASS DSH read-only tool call, matched random file content");
        rmSync(join(work, "ticket.txt"));

        const second = await run([
            ...args.slice(0, -1),
            "--session-id",
            sessionId,
            "Repeat exactly the ticket value from the previous turn. Do not call tools.",
        ]);
        if (!second || second.id !== sessionId || second.tools) {
            throw new GatewayError("resume_failed", "DSH resume failed");
        }
        console.log("PASS DSH restarted, resumed same session and recovered ticket without file or tool");
    }
} finally {
    rmSync(dir, { recursive: true, force: true });
}
