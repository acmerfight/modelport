import { z } from "zod";
import type { Mode } from "../../shared/contracts/api.ts";
import type { Progress, Result } from "../contracts/ports.ts";
import { Fault } from "../domain/error.ts";

import { finalOutput } from "../domain/output.ts";

const frame = z.object({ type: z.string(), delta: z.string().optional(), response: z.unknown().optional() });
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
                    case "response.incomplete":
                    case "response.completed": {
                        const partial = e.type === "response.incomplete";
                        const { text, result } = finalOutput(e.response, mode, search, image, partial);
                        if (!sent && text) {
                            yield { type: "text", value: text };
                        }
                        return result;
                    }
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
