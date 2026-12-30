import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { GatewayError } from "../contracts/error.ts";
import { deadline } from "../infrastructure/deadline.ts";
import { checkDirectory, publishImage, referenceImage } from "../infrastructure/tool-images.ts";
import { codexTools } from "../locale/zh.ts";
import { productionBase, toolClient } from "../provider/tool-client.ts";

const prompt = z.string().trim().min(1).max(4000);
async function run(parent: AbortSignal, operation: (signal: AbortSignal) => Promise<string>): Promise<CallToolResult> {
    const signal = deadline(280000, parent);
    try {
        const text = await operation(signal);
        return { content: [{ type: "text", text }] };
    } catch (error) {
        const code = parent.aborted
            ? "cancelled"
            : signal.aborted
              ? "deadline_exceeded"
              : error instanceof GatewayError
                ? error.code
                : "outcome_unknown";
        const hint = [
            "invalid_api_key",
            "insufficient_quota",
            "access_denied",
            "rate_limited",
            "invalid_reference",
            "invalid_filename",
            "unsafe_directory",
        ].includes(code)
            ? codexTools.refused
            : codexTools.uncertain;
        return { isError: true, content: [{ type: "text", text: `${code} ${hint}` }] };
    }
}
if (process.argv[2] === "--config") {
    console.log(`[mcp_servers.modelport]
command = ${JSON.stringify(process.execPath)}
args = [${JSON.stringify(import.meta.filename)}]
env_vars = ["MODELPORT_API_KEY", "MODELPORT_MODEL"]
tool_timeout_sec = 300`);
} else {
    const request = toolClient(
        process.argv[2] ?? productionBase,
        process.env["MODELPORT_API_KEY"] ?? "",
        process.env["MODELPORT_MODEL"] ?? "gpt-6.3-astra",
    );
    serveStdio(() => {
        const server = new McpServer({ name: "modelport", version: "1.0.0" }, { capabilities: { tools: {} } });
        server.registerTool(
            "web_search",
            { description: codexTools.search, inputSchema: z.strictObject({ query: prompt }) },
            ({ query }, ctx) =>
                run(
                    ctx.mcpReq.signal,
                    async (signal) =>
                        `${codexTools.untrusted}\n${await request({ type: "web_search", query }, signal)}`,
                ),
        );
        server.registerTool(
            "generate_image",
            { description: codexTools.draw, inputSchema: z.strictObject({ prompt }) },
            ({ prompt }, ctx) =>
                run(ctx.mcpReq.signal, async (signal) => {
                    await checkDirectory();
                    return publishImage(await request({ type: "image_generation", prompt }, signal), signal);
                }),
        );
        server.registerTool(
            "edit_image",
            {
                description: codexTools.edit,
                inputSchema: z.strictObject({ filename: z.string().min(1).max(102), prompt }),
            },
            ({ filename, prompt }, ctx) =>
                run(ctx.mcpReq.signal, async (signal) => {
                    const image = await referenceImage(filename, signal).catch((error: unknown) => {
                        if (error instanceof GatewayError && error.code !== "invalid_image") {
                            throw error;
                        }
                        throw new GatewayError("invalid_reference", "Invalid reference", error);
                    });
                    return publishImage(await request({ type: "image_generation", prompt, image }, signal), signal);
                }),
        );
        return server;
    });
}
