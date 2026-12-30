import { z } from "zod";
import { citation, type Mode, type Source } from "../../shared/contracts/api.ts";
import type { Progress, Result } from "../contracts/ports.ts";
import { Fault } from "../domain/error.ts";

const frame = z.object({ type: z.string(), delta: z.string().optional(), response: z.unknown().optional() });
const completion = z.object({
    status: z.literal("completed"),
    output: z
        .array(
            z.object({
                type: z.string(),
                status: z.string().optional(),
                result: z.unknown().optional(),
                action: z.unknown().optional(),
                content: z.unknown().optional(),
            }),
        )
        .max(256),
});
const annotation = citation.extend({
    type: z.literal("url_citation"),
    title: z
        .string()
        .catch("")
        .transform((t) => t.slice(0, 240)),
});
const part = z.object({
    type: z.string(),
    text: z.string().optional(),
    refusal: z.string().optional(),
    annotations: z.array(z.unknown()).optional(),
});
function finalOutput(raw: unknown, mode: Mode, search: boolean, image: boolean) {
    const response = completion.parse(raw);
    const sources: Source[] = [];
    let jpeg: string | undefined;
    let text = "";
    const searched = response.output.some((t) => t.type === "web_search_call" && t.status === "completed");
    for (const item of response.output) {
        if (item.type === "image_generation_call" && item.status === "completed") {
            if (
                !image ||
                jpeg ||
                typeof item.result !== "string" ||
                item.result.length > 1200000 ||
                !item.result.startsWith("/9j/") ||
                !z.base64().safeParse(item.result).success ||
                !atob(item.result).endsWith("\xff\xd9")
            ) {
                throw new Fault(502, "invalid_image");
            }
            jpeg = item.result;
        }
        if (item.type !== "message") {
            continue;
        }
        for (const p of part.array().parse(item.content)) {
            text += p.type === "output_text" ? (p.text ?? "") : (p.refusal ?? "");
            if (!search || !searched) {
                continue;
            }
            for (const a of p.annotations ?? []) {
                const parsed = annotation.safeParse(a);
                if (parsed.success && sources.length < 16 && !sources.some((s) => s.url === parsed.data.url)) {
                    const { url, title } = parsed.data;
                    sources.push({ url, title });
                }
            }
        }
    }
    // 部分网页打开事件没有文本标注，只接受实际检索事件提供的链接。
    if (search && searched && !sources.length) {
        for (const item of response.output) {
            if (item.type !== "web_search_call" || item.status !== "completed") {
                continue;
            }
            const action = z
                .object({ url: z.string().optional(), sources: z.array(z.unknown()).optional() })
                .safeParse(item.action);
            if (!action.success) {
                continue;
            }
            for (const row of [{ url: action.data.url }, ...(action.data.sources ?? [])]) {
                const link = citation.pick({ url: true }).safeParse(row);
                if (link.success && sources.length < 5 && !sources.some((s) => s.url === link.data.url)) {
                    sources.push({ url: link.data.url, title: new URL(link.data.url).hostname });
                }
            }
        }
    }
    if (mode === "search" && !sources.length) {
        throw new Fault(502, "no_sources");
    }
    if (mode === "image" && !jpeg) {
        throw new Fault(502, "no_image");
    }
    return { text, result: jpeg ? { sources, jpeg } : { sources } };
}

export async function* responses(
    response: Response,
    mode: Mode,
    search: boolean,
    image: boolean,
    signal: AbortSignal,
): AsyncGenerator<Progress, Result> {
    if (!response.body) {
        throw new Fault(502, "interrupted");
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    // A stalled response body may ignore the transport signal. Wake the pending read too.
    const cancel = () => {
        void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", cancel, { once: true });
    let pending = "",
        sent = false;
    try {
        for (;;) {
            signal.throwIfAborted();
            const { value, done } = await reader.read();
            signal.throwIfAborted();
            if (done) {
                throw new Fault(502, "interrupted");
            }
            const lines = (pending + value).split("\n");
            pending = lines.pop() ?? "";
            if (pending.length > 4000000) {
                throw new Fault(502, "incomplete");
            }
            for (const line of lines) {
                if (!line.startsWith("data:")) {
                    continue;
                }
                const raw = line.slice(5).trim();
                if (raw === "[DONE]" || raw.length > 4000000) {
                    throw new Fault(502, "interrupted");
                }
                const e = frame.parse(JSON.parse(raw));
                switch (e.type) {
                    case "response.web_search_call.searching":
                        yield { type: "status", value: "searching" };
                        break;
                    case "response.image_generation_call.generating":
                        yield { type: "status", value: "drawing" };
                        break;
                    case "response.output_text.delta":
                    case "response.refusal.delta":
                        if (e.delta) {
                            sent = true;
                            yield { type: "text", value: e.delta };
                        }
                        break;
                    case "response.completed": {
                        const { text, result } = finalOutput(e.response, mode, search, image);
                        if (!sent && text) {
                            yield { type: "text", value: text };
                        }
                        return result;
                    }
                    case "response.incomplete":
                        throw new Fault(502, "incomplete");
                    case "error":
                    case "response.failed":
                    case "response.cancelled":
                        throw new Fault(502, "interrupted");
                }
            }
        }
    } finally {
        signal.removeEventListener("abort", cancel);
        cancel();
        reader.releaseLock();
    }
}
