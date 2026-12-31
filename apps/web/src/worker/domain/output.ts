import { drawingJpeg } from "@modelport/contracts";
import { z } from "zod";
import type { Mode } from "../../shared/contracts/api.ts";
import { answerBuilder } from "./citations.ts";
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
const part = z.object({
    type: z.string(),
    text: z.string().optional(),
    refusal: z.string().optional(),
    annotations: z.array(z.unknown()).catch([]),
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
    const builder = answerBuilder();
    let jpeg: string | undefined;

    const searched = response.output.some((t) => t.type === "web_search_call" && t.status === "completed");
    for (const item of response.output) {
        if (item.type === "image_generation_call" && item.status === "completed") {
            if (!image || jpeg || !drawingJpeg(item.result)) {
                throw new Fault(502, "invalid_image");
            }
            jpeg = item.result;
        }
        if (search && item.type === "web_search_call" && item.status === "completed") {
            builder.visit(item.action);
        }
        if (item.type !== "message") {
            continue;
        }
        for (const p of part.array().parse(item.content)) {
            builder.append(
                p.type === "output_text" ? (p.text ?? "") : (p.refusal ?? ""),
                search && searched ? p.annotations : [],
            );
        }
    }
    const { invalid, unresolved, ...result } = builder.finish();
    if (partial && !jpeg) {
        throw new Fault(502, "incomplete");
    }
    if (mode === "search" && !result.sources.length && !result.references.length) {
        throw new Fault(502, "no_sources");
    }
    if (mode === "image" && !jpeg) {
        throw new Fault(502, "no_image");
    }
    if (!result.answer.trim() && !jpeg) {
        throw new Fault(502, "interrupted");
    }
    return { invalid, unresolved, result: jpeg ? { ...result, jpeg } : result };
}
