import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sharedGateway } from "../src/shared.mts";

// Two live smoke tests on the fixed listener. Isolated client state only.

const local = fileURLToPath(new URL("../.local/", import.meta.url));
const model = "gpt-6.3-astra";
const { url, token } = await sharedGateway();
const omp = join(local, "omp-test/node_modules");
const cc = join(local, "claude-test/node_modules/@anthropic-ai/claude-code-darwin-arm64/claude");
const log = () => readFileSync(join(local, "requests.jsonl"), "utf8").trim().split("\n");
const base = mkdtempSync(join(local, "two-smoke-"));
try {
    for (const type of ["omp", "claude"]) {
        const home = join(base, type),
            cwd = join(home, "work");
        mkdirSync(cwd, { recursive: true, mode: 0o700 });
        const code = randomBytes(6).toString("hex");
        writeFileSync(join(cwd, "value.txt"), code);
        const env = { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: "/bin/zsh", LANG: "en_US.UTF-8" };
        const prompt =
            "Read only value.txt in this directory with a read tool and reply only with its contents. Do not use any other tool.";
        let bin: string, args: string[], endpoint: string;
        if (type === "omp") {
            bin = join(omp, "@oven/bun-darwin-aarch64/bin/bun");
            args = [
                join(omp, "@oh-my-pi/pi-coding-agent/dist/cli.js"),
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
                "-p",
                prompt,
            ];
            Object.assign(env, { PI_CODING_AGENT_DIR: home, BENCH_API_KEY: token, PI_SKIP_VERSION_CHECK: "1" });
            writeFileSync(
                join(home, "models.yml"),
                JSON.stringify({
                    providers: {
                        bench: {
                            baseUrl: url,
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
            endpoint = "/v1/responses";
        } else {
            bin = cc;
            args = [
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
                "--output-format",
                "json",
                prompt,
            ];
            Object.assign(env, {
                ANTHROPIC_BASE_URL: url.slice(0, -3),
                ANTHROPIC_API_KEY: token,
                CLAUDE_CONFIG_DIR: join(home, "cc"),
                CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
                CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
                CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000",
                MAX_THINKING_TOKENS: "0",
            });
            endpoint = "/v1/messages";
        }
        const offset = log().length;
        try {
            const request = promisify(execFile)(bin, args, { env, cwd, timeout: 90000 });
            request.child.stdin?.end();
            const { stdout } = await request;
            const output = type === "omp" ? stdout.trim() : JSON.parse(stdout).result.trim();
            const rows = log()
                .slice(offset)
                .map((line) => JSON.parse(line))
                .filter((r) => r.endpoint === endpoint && r.model === model);
            assert.ok(output === code);
            assert.ok(
                rows.length >= 2 &&
                    rows.every((r) => r.outcome === "completed" && r.effort === "low") &&
                    rows.some((r) => r.calls === 1) &&
                    rows.some((r) => r.toolResults > 0),
            );
            console.log("PASS", type, endpoint, rows.length, "requests, exact random file match");
        } catch (e) {
            if (!(e instanceof Error)) {
                throw e;
            }
            console.log("FAIL", type, e.name, "code" in e ? e.code : undefined);
            process.exitCode = 1;
        }
    }
} finally {
    rmSync(base, { recursive: true, force: true });
}
