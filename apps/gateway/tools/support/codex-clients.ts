import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { GatewayError } from "../../src/contracts/error.ts";

function check(value: unknown, code: string): asserts value {
    if (!value) {
        throw new GatewayError(code, "Client acceptance failed");
    }
}
export function required(name: string) {
    const value = process.env[name];
    check(value, "missing_configuration");
    return value;
}
export function clientOptions(dir: string) {
    return {
        cwd: dir,
        env: { CODEX_HOME: dir, HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
    };
}

const tasks = ["search", "generate_image", "edit_image"] as const;
type Task = (typeof tasks)[number];
function prompt(task: Task, filename: string) {
    switch (task) {
        case "search":
            return "Use native web search to find the release date of Node.js v24.0.0 on the official nodejs.org site. Include the official source URL. Do not use other tools.";
        case "generate_image":
            return "Use only ModelPort generate_image once to draw one centered orange ball on a plain blue background without text. Return the exact path. No shell.";
        case "edit_image":
            return `Use only ModelPort edit_image once on the file ${filename}. Change the ball to bright green and preserve the blue background. Return the new path. No shell.`;
    }
}

const itemSchema = z.object({
    type: z.string(),
    text: z.string().optional(),
    server: z.string().optional(),
    tool: z.string().optional(),
    status: z.string().optional(),
    result: z.object({ content: z.array(z.object({ text: z.string().optional() })) }).nullish(),
});
type Item = z.infer<typeof itemSchema>;
function evidence() {
    const images = new Map<string, Buffer>();
    let source = false,
        searched = false;
    return {
        record(task: Task, item: Item) {
            if (item.type === "web_search" || item.type === "webSearch") {
                searched = true;
            }
            if (task === "search" && item.text?.includes("https://nodejs.org/") && item.text.includes("2025")) {
                source = true;
            }
            if (item.type !== "mcp_tool_call" && item.type !== "mcpToolCall") {
                return;
            }
            check(item.server === "modelport" && item.tool === task && item.status === "completed", "tool_failed");
            const file = item.result?.content[0]?.text;
            check(
                file &&
                    dirname(file) === join(homedir(), ".modelport-images") &&
                    /^[a-f0-9-]{36}\.jpg$/.test(basename(file)),
                "unexpected_path",
            );
            const bytes = readFileSync(file);
            images.set(file, bytes);
            check(
                bytes.length > 1024 &&
                    bytes.readUInt16BE() === 0xffd8 &&
                    bytes.readUInt16BE(bytes.length - 2) === 0xffd9,
                "invalid_jpeg",
            );
        },
        finish(task: Task) {
            const [first, second] = images.values();
            if (task === "search") {
                check(searched && source, "missing_source");
            }
            if (task === "generate_image") {
                check(images.size === 1, "missing_generation");
            }
            if (task === "edit_image") {
                check(images.size === 2 && first && second && !first.equals(second), "missing_edit");
            }
            console.log("Verified", task, images.size, "JPEGs");
            return basename(images.keys().next().value ?? "");
        },
        clear() {
            for (const path of images.keys()) {
                rmSync(path, { force: true });
            }
        },
    };
}

export function cli(dir: string) {
    console.log("Codex CLI");
    const proof = evidence();
    let file = "";
    try {
        for (const task of tasks) {
            const approval =
                task === "search" ? [] : ["-c", `mcp_servers.modelport.tools.${task}.approval_mode="approve"`];
            const run = spawnSync(
                required("CLI_BIN"),
                [
                    "--strict-config",
                    "exec",
                    "--skip-git-repo-check",
                    "--sandbox",
                    "read-only",
                    "--ephemeral",
                    "--json",
                    ...approval,
                    prompt(task, file),
                ],
                { ...clientOptions(dir), encoding: "utf8", timeout: 330000, stdio: ["ignore", "pipe", "ignore"] },
            );
            const event = z.object({ type: z.string(), item: z.unknown().optional() });
            for (const line of (run.stdout ?? "").trim().split("\n").filter(Boolean)) {
                const v = event.parse(JSON.parse(line));
                if (v.type === "item.completed") {
                    proof.record(task, itemSchema.parse(v.item));
                }
            }
            check(run.status === 0, "cli_failed");
            file = proof.finish(task);
        }
    } finally {
        proof.clear();
    }
}

const eventSchema = z.object({
    id: z.union([z.number(), z.string()]).optional(),
    method: z.string().optional(),
    error: z.unknown().optional(),
    result: z.unknown().optional(),
    params: z
        .object({
            serverName: z.string().optional(),
            message: z.string().optional(),
            item: z.unknown().optional(),
            turn: z.unknown().optional(),
        })
        .nullish(),
});

export async function desktop(dir: string) {
    console.log("Codex desktop app-server");
    const proof = evidence();
    const proc = spawn(required("DESKTOP_BIN"), ["app-server"], {
        ...clientOptions(dir),
        stdio: ["pipe", "pipe", "ignore"],
        timeout: 720000,
    });
    const write = (v: unknown) => proc.stdin.write(`${JSON.stringify(v)}\n`);
    let threadId = "",
        index = 0;
    const next = (task: Task, file: string) =>
        write({
            id: 100 + index,
            method: "turn/start",
            params: { threadId, input: [{ type: "text", text: prompt(task, file), text_elements: [] }] },
        });
    const ready = z.object({ modelProvider: z.literal("modelport"), thread: z.object({ id: z.string() }) });
    const status = z.object({
        data: z.array(
            z.object({ name: z.string(), runtimeStatus: z.string(), tools: z.record(z.string(), z.unknown()) }),
        ),
    });
    try {
        write({
            id: 1,
            method: "initialize",
            params: { clientInfo: { name: "modelport_qa", version: "1" }, capabilities: { experimentalApi: true } },
        });
        for await (const line of createInterface({ input: proc.stdout })) {
            const v = eventSchema.parse(JSON.parse(line));
            const task = tasks[index];
            check(task && !v.error && v.method !== "error", "desktop_failed");
            if (v.method && v.id != null) {
                check(
                    v.method === "mcpServer/elicitation/request" &&
                        v.params?.serverName === "modelport" &&
                        task !== "search" &&
                        v.params.message?.includes(`"${task}"`),
                    "unrecognized_approval",
                );
                write({ id: v.id, result: { action: "accept", content: null, _meta: null } });
            } else if (v.id === 1) {
                write({ method: "initialized", params: {} });
                write({
                    id: 2,
                    method: "thread/start",
                    params: { cwd: dir, sandbox: "read-only", approvalPolicy: "on-request", ephemeral: true },
                });
            } else if (v.id === 2) {
                threadId = ready.parse(v.result).thread.id;
                write({ id: 3, method: "mcpServerStatus/list", params: { threadId, serverName: "modelport" } });
            } else if (v.id === 3) {
                const server = status.parse(v.result).data.find((s) => s.name === "modelport");
                check(
                    server?.runtimeStatus === "connected" &&
                        Object.keys(server.tools).sort().join(",") === "edit_image,generate_image",
                    "tool_registration_failed",
                );
                next(task, "");
            } else if (v.method === "item/completed") {
                proof.record(task, itemSchema.parse(v.params?.item));
            } else if (v.method === "turn/completed") {
                z.object({ status: z.literal("completed") }).parse(v.params?.turn);
                const file = proof.finish(task);
                const upcoming = tasks[++index];
                if (!upcoming) {
                    return;
                }
                next(upcoming, file);
            }
        }
        throw new GatewayError("desktop_exit", "Unexpected desktop exit");
    } finally {
        proc.stdin.end();
        proc.kill();
        proof.clear();
    }
}
