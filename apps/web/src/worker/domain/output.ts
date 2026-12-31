import { drawingJpeg } from "@modelport/contracts";
import { z } from "zod";
import { citation, type Mode, type Source } from "../../shared/contracts/api.ts";
import { sourceIdentity } from "../../shared/source.ts";
import { Fault } from "./error.ts";

const completion = z.object({
    status: z.enum(["completed", "incomplete"]),
    incomplete_details: z.object({ reason: z.string() }).nullish(),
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
export function finalOutput(raw: unknown, mode: Mode, search: boolean, image: boolean, partial = false) {
    const response = completion.parse(raw);
    if (
        partial
            ? response.status !== "incomplete" || response.incomplete_details?.reason !== "max_output_tokens"
            : response.status !== "completed"
    ) {
        throw new Fault(502, "incomplete");
    }
    const sources: Source[] = [];
    let jpeg: string | undefined;
    let text = "";
    const searched = response.output.some((t) => t.type === "web_search_call" && t.status === "completed");
    for (const item of response.output) {
        if (item.type === "image_generation_call" && item.status === "completed") {
            if (!image || jpeg || !drawingJpeg(item.result)) {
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
                if (
                    parsed.success &&
                    sources.length < 16 &&
                    !sources.some((s) => sourceIdentity(s.url) === sourceIdentity(parsed.data.url))
                ) {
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
                if (
                    link.success &&
                    sources.length < 5 &&
                    !sources.some((s) => sourceIdentity(s.url) === sourceIdentity(link.data.url))
                ) {
                    sources.push({ url: link.data.url, title: new URL(link.data.url).hostname });
                }
            }
        }
    }
    if (partial && !jpeg) {
        throw new Fault(502, "incomplete");
    }
    if (mode === "search" && !sources.length) {
        throw new Fault(502, "no_sources");
    }
    if (mode === "image" && !jpeg) {
        throw new Fault(502, "no_image");
    }
    return { text, result: jpeg ? { sources, jpeg } : { sources } };
}
