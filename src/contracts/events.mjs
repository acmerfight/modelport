export async function* events(stream, touch = () => {}) {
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
            let event;
            try {
                event = JSON.parse(data);
            } catch {
                throw new Error("Invalid SSE JSON");
            }
            yield event;
        }
    }
}
