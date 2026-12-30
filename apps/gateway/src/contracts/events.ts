import { GatewayError } from "./error.ts";
import type { ProviderEvent } from "./wire.ts";
import { isRecord } from "./wire.ts";

function isEvent(value: unknown): value is ProviderEvent {
    return isRecord(value) && typeof value["type"] === "string";
}

export async function* events(stream: Response["body"], touch = () => {}): AsyncGenerator<ProviderEvent> {
    if (!stream) {
        throw new GatewayError("missing_stream", "Missing SSE body");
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
            } catch (cause) {
                throw new GatewayError("invalid_upstream_event", "Invalid SSE JSON", cause);
            }
            if (!isEvent(event)) {
                throw new GatewayError("invalid_upstream_event", "Invalid SSE event");
            }
            yield event;
        }
    }
}
