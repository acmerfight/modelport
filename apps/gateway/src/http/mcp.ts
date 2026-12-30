import type http from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { type CallToolResult, createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { GatewayError } from "../contracts/error.ts";
import type { Action, ToolClient } from "../contracts/tools.ts";
import type { Models } from "../contracts/wire.ts";
import type { readPolicy } from "../domain/key-policy.ts";
import { idleClock } from "../infrastructure/idle-clock.ts";
import { remoteTools } from "../locale/zh.ts";
import { toolImages } from "../service/tool-images.ts";
import { capabilities } from "./capabilities.ts";
import { allowedModel } from "./catalog.ts";

type Context = {
    readonly base: string;
    readonly key: string;
    readonly origin: string;
    readonly active: (signal: AbortSignal) => Promise<boolean>;
    readonly stateOwner: string;
    readonly signal: AbortSignal;
    readonly policy: ReturnType<typeof readPolicy> | undefined;
};

const request_id = z.uuid().optional().describe(remoteTools.request_id);
const prompt = z.string().trim().min(1).max(16_000);
const image = z.string().min(1).max(7_000_000);
const maxRequestBodySize = 8 * 1024 * 1024;

function failed(code: string): CallToolResult {
    return { isError: true, content: [{ type: "text", text: code + " " + remoteTools.failed }] };
}

export function remoteMcp(models: Models, client: ToolClient) {
    const images = toolImages();

    function tools({ base, key, stateOwner, signal, policy, origin, active }: Context) {
        const server = new McpServer({ name: "modelport", version: "1.0.0" });
        const available = models.filter((model) => allowedModel(model.id, policy)).map(capabilities);
        const preferred = policy?.defaultModel ?? "gpt-6.3-astra";
        const choose = (tool: string) => {
            const eligible = available.filter(
                (spec) => spec.hosted_tools.includes(tool) && (tool === "web_search" || spec.input.includes("image")),
            );
            return eligible.find((spec) => spec.id === preferred) ?? eligible[0];
        };
        async function run(
            model: string,
            action: Action,
            requestId: string | undefined,
            cancel: AbortSignal,
        ): Promise<CallToolResult> {
            const deadline = idleClock(270_000);
            const work = AbortSignal.any([signal, cancel, deadline.signal]);
            try {
                work.throwIfAborted();
                const result = await client(base, key, model)(action, work, requestId);
                work.throwIfAborted();
                if (!(await active(work))) {
                    return failed("access_denied");
                }
                if (action.type === "web_search") {
                    return { content: [{ type: "text", text: result }] };
                }
                const saved = images.save(stateOwner, result, Date.now(), active);
                if (!saved) {
                    return failed("invalid_image_result");
                }
                const link = origin + "/mcp/images/" + saved.ticket + ".jpg";
                return {
                    content: [
                        { type: "text", text: saved.id },
                        { type: "image", mimeType: "image/jpeg", data: result },
                        { type: "text", text: remoteTools.links(link) },
                    ],
                };
            } catch (error) {
                return failed(
                    deadline.signal.aborted
                        ? "timeout"
                        : work.aborted
                          ? "cancelled"
                          : error instanceof GatewayError
                            ? error.code
                            : "request_failed",
                );
            } finally {
                deadline.stop();
            }
        }
        const search = choose("web_search");
        if (search) {
            server.registerTool(
                "web_search",
                { description: remoteTools.web_search, inputSchema: z.strictObject({ query: prompt, request_id }) },
                (args, ctx) =>
                    run(search.id, { type: "web_search", query: args.query }, args.request_id, ctx.mcpReq.signal),
            );
        }
        const drawing = choose("image_generation");
        if (drawing) {
            server.registerTool(
                "generate_image",
                { description: remoteTools.generate_image, inputSchema: z.strictObject({ prompt, request_id }) },
                (args, ctx) =>
                    run(
                        drawing.id,
                        { type: "image_generation", prompt: args.prompt },
                        args.request_id,
                        ctx.mcpReq.signal,
                    ),
            );
            server.registerTool(
                "edit_image",
                { description: remoteTools.edit_image, inputSchema: z.strictObject({ prompt, image, request_id }) },
                (args, ctx) => {
                    const source = images.source(stateOwner, args.image, Date.now());
                    return source
                        ? run(
                              drawing.id,
                              { type: "image_generation", prompt: args.prompt, image: source },
                              args.request_id,
                              ctx.mcpReq.signal,
                          )
                        : failed("invalid_image_reference");
                },
            );
        }
        return server;
    }

    return {
        async serve(req: http.IncomingMessage, res: http.ServerResponse, context: Context) {
            res.setHeader("cache-control", "no-store");
            const handler = createMcpHandler(() => tools(context), {
                maxRequestBodySize,
                maxSubscriptions: 0,
                responseMode: "sse",
                keepAliveMs: 15_000,
            });
            try {
                await toNodeHandler(handler, { maxRequestBodySize })(
                    {
                        method: "POST",
                        url: "/mcp",
                        headers: req.headers,
                        [Symbol.asyncIterator]: () => req[Symbol.asyncIterator](),
                    },
                    res,
                );
            } finally {
                await handler.close();
            }
        },
        attach: images.attach,
        download: images.download,
        close: images.close,
    };
}
