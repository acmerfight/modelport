import type http from "node:http";
import { drawingJpeg } from "@modelport/contracts";
import type { Draft, ProviderEvent } from "../contracts/wire.ts";
import { providerFailure } from "../domain/api-errors.ts";
import { generated, meterTools } from "../domain/image-usage.ts";
import type { classifyResult } from "../domain/outcome.ts";
import { failure, readUsage } from "../domain/streaming.ts";
import type { idleClock } from "../infrastructure/idle-clock.ts";
import type { responseState } from "../service/response-state.ts";
import { chatResponse } from "./chat.ts";
import { messagesResponse } from "./messages.ts";
import type { prepare } from "./prepare.ts";
import { publicEvent } from "./protocol.ts";
import { isFailure, reply } from "./reply.ts";
import type { Progress } from "./types.ts";

// Terminal usage must survive failures while writing to a disconnected client.
export type Delivery = {
    readonly provider: Parameters<typeof classifyResult>[0]["provider"];
    readonly sequence: number;
    readonly calls: number;
    readonly drawing?: boolean;
};
type Context = {
    readonly res: http.ServerResponse;
    readonly record: Draft<Progress>;
    readonly histories: ReturnType<typeof responseState>;
    readonly stateOwner: string;
    readonly clock: ReturnType<typeof idleClock>;
    readonly progress: ReturnType<typeof idleClock>;
    readonly delivery: Draft<Delivery>;
    readonly saveResult: ((output: readonly unknown[]) => boolean) | undefined;
    readonly write: (data: string) => Promise<void>;
    readonly finish: (data: string) => void;
};
export async function deliver(
    events: AsyncIterable<ProviderEvent>,
    prepared: Awaited<ReturnType<typeof prepare>>,
    { res, record, histories, stateOwner, clock, progress, delivery, saveResult, write, finish }: Context,
) {
    const { signal } = progress;
    const { started } = record;
    const { body, key, previous, base, convertMessages, convertChat, protocol } = prepared;
    const { messages, chat, compact, imageAPI } = protocol;
    const finishedItems = [];
    for await (const event of events) {
        const e: Draft<ProviderEvent> = event?.response ? { ...event, response: { ...event.response } } : event;
        if (typeof e?.type !== "string" || !/^[-a-zA-Z0-9_.]+$/.test(e.type)) {
            throw failure("invalid_upstream_event");
        }
        signal.throwIfAborted();
        clock.touch();
        if (!publicEvent(e.type)) {
            continue;
        }
        if (
            e.type?.endsWith(".delta") ||
            e.type === "response.web_search_call.searching" ||
            e.type === "response.image_generation_call.generating" ||
            (e.type === "response.image_generation_call.partial_image" &&
                typeof e.partial_image_b64 === "string" &&
                e.partial_image_b64.length > 0) ||
            e.type === "response.output_item.done" ||
            e.type === "response.completed"
        ) {
            progress.touch();
            record.maxProgressGapMs = Math.max(
                record.maxProgressGapMs ?? 0,
                Date.now() - (record.lastProgressAt ?? started),
            );
            record.lastProgressAt = Date.now();
            record.firstProgressMs ??= record.lastProgressAt - started;
        }
        record.stage = "stream";
        record.events++;
        record.firstMs ??= Date.now() - started;
        record.lastAt = Date.now();
        if (e.type === "response.output_text.delta" && e.delta) {
            record.firstTextMs ??= Date.now() - started;
        }
        if (
            saveResult &&
            (e.type === "response.image_generation_call.generating" ||
                e.type === "response.image_generation_call.partial_image" ||
                e.item?.type === "image_generation_call")
        ) {
            delivery.drawing = true;
        }
        if (e.type === "response.output_item.done" && e.item) {
            finishedItems.push(e.item);
        }
        const incomplete = e.type === "response.incomplete";
        const terminal = e.type === "response.completed" || incomplete;
        if (["response.failed", "error", "response.cancelled"].includes(e.type)) {
            throw providerFailure(e);
        }
        if (terminal) {
            const r = e.response;
            if (!r || (r.status && r.status !== (incomplete ? "incomplete" : "completed"))) {
                throw failure("invalid_terminal_response");
            }
            if (!r.output?.length) {
                r.output = finishedItems;
            }
            if (!Array.isArray(r.output)) {
                throw failure("invalid_terminal_response");
            }
            delivery.provider = incomplete ? "incomplete" : "completed";
            // A completed image can precede a truncated text response.
            // Intermediate snapshots are not settled costs, even when all counts are present.
            record.usage = meterTools(r, readUsage(r.usage ?? e.usage));
            const images = saveResult ? generated(r.output) : [];
            if (saveResult) {
                if (images.length) {
                    delivery.drawing = true;
                }
                const output = r.output.filter((item) =>
                    ["image_generation_call", "message", "web_search_call"].includes(item.type),
                );
                if (
                    (images.length > 0 &&
                        (images.length !== 1 || images[0]?.status !== "completed" || !drawingJpeg(images[0].result))) ||
                    (incomplete && (!images.length || r.incomplete_details?.reason !== "max_output_tokens")) ||
                    !saveResult(output)
                ) {
                    throw failure("result_not_saved", 502);
                }
            }
            if (record.usage?.images && !res.headersSent) {
                res.setHeader("x-local-generated-images", String(record.usage.images));
                if (record.usage.imageTokens) {
                    res.setHeader("x-local-image-tokens", String(record.usage.imageTokens));
                }
            }
            r.status = incomplete ? "incomplete" : "completed";
            if (incomplete) {
                r.error = null;
                record.incompleteReason = ["max_output_tokens", "content_filter"].includes(
                    r.incomplete_details?.reason ?? "",
                )
                    ? (r.incomplete_details?.reason ?? "unknown")
                    : "unknown";
            }
            delivery.calls = r.output.filter((i) => ["function_call", "custom_tool_call"].includes(i.type)).length;
            if (compact) {
                if (incomplete || !r.output.some((i) => i.type === "compaction" && i.encrypted_content)) {
                    throw failure("missing_compaction");
                }
                reply(res, 200, {
                    id: r.id,
                    object: "response.compaction",
                    created_at: r.created_at ?? base.created,
                    output: r.output,
                    usage: r.usage,
                });
                return "completed";
            }
            if (body.store === true && !incomplete) {
                try {
                    histories.remember(body, key, r, stateOwner);
                    r.store = true;
                } catch (error) {
                    // Failure to keep a volatile copy must not discard completed output.
                    r.store = false;
                    record.storeWarning =
                        isFailure(error) && error.code === "stored_response_too_large"
                            ? error.code
                            : "history_unavailable";
                    if (!res.headersSent) {
                        res.setHeader("x-local-store-warning", record.storeWarning);
                    }
                }
            }
        }
        if (!chat && e.response) {
            if (previous) {
                e.response.previous_response_id = previous;
            }
            if (body.store === true && !incomplete && !terminal) {
                e.response.store = false;
            }
        }
        if (body.stream) {
            if (convertMessages) {
                for (const chunk of convertMessages(e)) {
                    await write("event: " + chunk.type + "\ndata: " + JSON.stringify(chunk) + "\n\n");
                }
            } else if (convertChat) {
                for (const chunk of convertChat(e)) {
                    await write("data: " + JSON.stringify(chunk) + "\n\n");
                }
            } else {
                await write(
                    "event: " +
                        e.type +
                        "\ndata: " +
                        JSON.stringify({ ...e, sequence_number: delivery.sequence++ }) +
                        "\n\n",
                );
            }
        }
        if (terminal && e.response) {
            if (imageAPI) {
                const data = generated(e.response.output).map((i) => ({ b64_json: i.result }));
                if (!data.length) {
                    throw failure("missing_generated_image");
                }
                const usage = e.response.tool_usage?.image_gen ?? e.response.tool_usage?.image_generation;
                reply(res, 200, { created: base.created, data, usage, parent_usage: e.response.usage });
            } else if (body.stream) {
                finish(messages ? "" : "data: [DONE]\n\n");
            } else {
                reply(
                    res,
                    200,
                    messages ? messagesResponse(e.response, base) : chat ? chatResponse(e.response, base) : e.response,
                );
            }
            return incomplete ? "incomplete" : "completed";
        }
    }
    throw failure("upstream_stream_closed");
}
