import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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
function prompt(task: Task) {
    switch (task) {
        case "search":
            return "Use native web search to find the release date of Node.js v24.0.0 on the official nodejs.org site. Include the official source URL. Do not use other tools.";
        case "generate_image":
            return "Use only ModelPort generate_image once to draw one centered orange ball on a plain blue background without text. Show the image and include both preview and original download links. No shell.";
        case "edit_image":
            return "Use only ModelPort edit_image once on the attached local image, using the edit_image reference next to the attachment. Turn the orange ball green and preserve the blue background. Include both preview and original download links. No shell.";
    }
}

const itemSchema = z.object({
    type: z.string(),
    text: z.string().optional(),
    server: z.string().optional(),
    tool: z.string().optional(),
    status: z.string().optional(),
    result: z
        .object({
            content: z.array(
                z.object({ text: z.string().optional(), data: z.string().optional(), mimeType: z.string().optional() }),
            ),
        })
        .nullish(),
});
type Item = z.infer<typeof itemSchema>;
function evidence(dir: string, origin: string) {
    const file = join(dir, "reference.jpg");
    let preview = "",
        answer = "";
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
            if (item.text && task !== "search") {
                answer += item.text;
            }
            if (item.type !== "mcp_tool_call" && item.type !== "mcpToolCall") {
                return;
            }
            check(item.server === "modelport" && item.tool === task && item.status === "completed", "tool_failed");
            const id = item.result?.content[0]?.text;
            const image = item.result?.content[1];
            const links = item.result?.content[2]?.text ?? "";
            const path = links.match(/\((https?:\/\/[^)]+\/mcp\/images\/[a-f0-9]{48}\.jpg)\)/)?.[1];
            check(
                id && /^img_[a-f0-9]{40}$/.test(id) && image?.mimeType === "image/jpeg" && image.data,
                "missing_remote_image",
            );
            check(
                path && new URL(path).origin === origin && links.includes(path + "?download=1"),
                "invalid_image_link",
            );
            preview = path;
            const bytes = Buffer.from(image.data, "base64");
            images.set(id, bytes);
            check(
                bytes.length > 1024 &&
                    bytes.readUInt16BE() === 0xffd8 &&
                    bytes.readUInt16BE(bytes.length - 2) === 0xffd9,
                "invalid_jpeg",
            );
        },
        async finish(task: Task) {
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
            if (task !== "search") {
                const expected = task === "generate_image" ? first : second;
                check(expected && preview && answer.includes(preview + "?download=1"), "missing_download");
                for (const suffix of ["", "?download=1"]) {
                    const res = await fetch(preview + suffix, {
                        redirect: "error",
                        signal: AbortSignal.timeout(15000),
                    });
                    check(
                        res.ok &&
                            res.headers.get("content-type") === "image/jpeg" &&
                            res.headers.get("content-disposition")?.startsWith(suffix ? "attachment" : "inline"),
                        "invalid_delivery",
                    );
                    const bytes = Buffer.from(await res.arrayBuffer());
                    check(expected.equals(bytes), "image_mismatch");
                    if (suffix && task === "generate_image") {
                        writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
                    }
                }
                answer = "";
                preview = "";
            }
            console.log("Verified", task, images.size, "JPEGs");
            return file;
        },
        clear() {
            rmSync(file, { force: true });
        },
    };
}

export async function cli(dir: string, origin: string) {
    console.log("Codex CLI");
    const proof = evidence(dir, origin);
    let file = "";
    try {
        for (const task of tasks) {
            const approval =
                task === "search" ? [] : ["-c", `mcp_servers.modelport.tools.${task}.approval_mode="approve"`];
            const run = spawn(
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
                    ...(task === "edit_image" ? ["--image", file, "--"] : []),
                    prompt(task),
                ],
                {
                    ...clientOptions(dir),
                    timeout: 330000,
                    stdio: ["ignore", "pipe", "ignore"],
                },
            );
            const event = z.object({ type: z.string(), item: z.unknown().optional() });
            const exit = new Promise<boolean>((resolve) => {
                run.once("error", () => resolve(false));
                run.once("close", (code) => resolve(code === 0));
            });
            try {
                for await (const line of createInterface({ input: run.stdout })) {
                    const v = event.parse(JSON.parse(line));
                    if (v.type === "item.completed") {
                        proof.record(task, itemSchema.parse(v.item));
                    }
                }
                check(await exit, "cli_failed");
            } finally {
                if (run.exitCode === null) {
                    run.kill();
                }
            }
            file = await proof.finish(task);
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

export async function desktop(dir: string, origin: string) {
    console.log("Codex desktop app-server");
    const proof = evidence(dir, origin);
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
            params: {
                threadId,
                input: [
                    ...(task === "edit_image" ? [{ type: "localImage", path: file }] : []),
                    { type: "text", text: prompt(task), text_elements: [] },
                ],
            },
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
                const file = await proof.finish(task);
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
