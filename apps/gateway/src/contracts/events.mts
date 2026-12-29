import type { ProviderEvent } from "./wire.mts";
import { isRecord } from "./wire.mts";

function isEvent(value: unknown): value is ProviderEvent {
    return isRecord(value) && typeof value["type"] === "string";
}

export async function* events(stream: Response["body"], touch = () => {}): AsyncGenerator<ProviderEvent> {
    if (!stream) {
        throw new Error("Missing SSE body");
    }
    let pending = "";
    for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
        touch();
        pending += chunk;
        for (;;) {
            const boundary = /\r?\n\r?\n/.exec(pending);
            if (!boundary) {
                break;
            }
            const block = pending.slice(0, boundary.index);
            pending = pending.slice(boundary.index + boundary[0].length);
            const data = block
                .split(/\r?\n/)
                .filter((s) => s.startsWith("data:"))
                .map((s) => s.slice(5).trimStart())
                .join("\n");
            if (!data || data === "[DONE]") {
                continue;
            }
            let event: unknown;
            try {
                event = JSON.parse(data);
            } catch {
                throw new Error("Invalid SSE JSON");
            }
            if (!isEvent(event)) {
                throw Object.assign(new Error("Invalid SSE event"), { code: "invalid_upstream_event" });
            }
            yield event;
        }
    }
}
