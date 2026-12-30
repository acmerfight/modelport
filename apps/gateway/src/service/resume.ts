import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Draft } from "../contracts/wire.ts";

type Reject = (status: number, code: string) => void;

// Optional HTTP hop recovery. Off for ordinary clients so closing a normal
// stream is still a cancellation. A cursor is a count of delivered wire bytes.

export function streamWindows({ graceMs = 15000, capacity = 32, bytes = 1024 * 1024 } = {}) {
    const streams = new Map<
        string,
        {
            readonly identity: number | string;
            readonly resume: (
                res: ServerResponse,
                offset: string | readonly string[] | undefined,
                reject: Reject,
            ) => void;
            readonly done: boolean;
            readonly dispose: () => void;
        }
    >();
    function open(
        identity: string | number,
        initial: ServerResponse,
        abort: AbortController,
        record: Draft<{ readonly resumes?: number }>,
        signal = abort.signal,
    ) {
        if (streams.size >= capacity) {
            const completed = [...streams.values()].find((x) => x.done);
            if (!completed) {
                return null;
            }
            completed.dispose();
        }
        const id = randomBytes(20).toString("hex");
        let sink: ServerResponse | null = null,
            done = false,
            timer: NodeJS.Timeout | undefined,
            total = 0,
            start = 0,
            blocks: Buffer[] = [],
            disposed = false;
        const expire = () => {
            clearTimeout(timer);
            timer = setTimeout(dispose, graceMs);
            timer.unref();
        };
        function dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            clearTimeout(timer);
            streams.delete(id);
            blocks = [];
            if (!done) {
                abort.abort();
                sink?.destroy();
            }
        }
        function attach(res: ServerResponse) {
            clearTimeout(timer);
            sink = res;
            res.setHeader("x-local-stream-id", id);
            res.once("close", () => {
                if (sink !== res || disposed) {
                    return;
                }
                sink = null;
                if (!done) {
                    expire();
                }
            });
        }
        function remember(data: Buffer) {
            total += data.length;
            blocks.push(data);
            while (blocks.length > 4096 || total - start > bytes) {
                start += blocks.shift()?.length ?? 0;
            }
        }
        function write(data: string) {
            if (disposed || done) {
                return;
            }
            const buf = Buffer.from(data);
            remember(buf);
            const out = sink;
            if (!out || out.destroyed || out.write(buf)) {
                return;
            }
            return new Promise<void>((resolve) => {
                const release = () => {
                    out.off("drain", release);
                    out.off("close", release);
                    signal.removeEventListener("abort", release);
                    resolve();
                };
                out.once("drain", release);
                out.once("close", release);
                signal.addEventListener("abort", release, { once: true });
                if (out.destroyed || signal.aborted) {
                    release();
                }
            });
        }
        function end(data?: string) {
            if (disposed || done) {
                return;
            }
            if (data) {
                remember(Buffer.from(data));
            }
            done = true;
            sink?.end(data);
            expire();
        }
        function resume(res: ServerResponse, offset: string | readonly string[] | undefined, reject: Reject) {
            if (typeof offset !== "string" || !/^(0|[1-9][0-9]{0,14})$/.test(offset ?? "")) {
                return reject(400, "invalid_stream_offset");
            }
            const pos = Number(offset);
            if (pos < start || pos > total) {
                return reject(416, "stream_offset_unavailable");
            }
            if (!done && sink && !sink.destroyed) {
                return reject(409, "stream_still_attached");
            }
            if (!done) {
                attach(res);
            }
            res.writeHead(200, {
                "content-type": "text/event-stream",
                "cache-control": "no-store",
                "x-local-stream-id": id,
                "x-local-stream-offset": String(pos),
                "x-accel-buffering": "no",
            });
            let skip = pos - start;
            for (const block of blocks) {
                if (skip >= block.length) {
                    skip -= block.length;
                    continue;
                }
                res.write(block.subarray(skip));
                skip = 0;
            }
            if (done) {
                res.end();
            }
            record.resumes = (record.resumes ?? 0) + 1;
        }
        attach(initial);
        const stream = {
            identity,
            dispose,
            write,
            end,
            resume,
            get done() {
                return done;
            },
        };
        streams.set(id, stream);
        return stream;
    }
    return {
        open,
        handle(req: IncomingMessage, res: ServerResponse, id: string, identity: string | number, reject: Reject) {
            const s = streams.get(id);
            if (!s || s.identity !== identity) {
                return reject(404, "stream_not_found");
            }
            if (req.method === "DELETE") {
                s.dispose();
                res.writeHead(204);
                res.end();
                return;
            }
            if (req.method !== "GET") {
                res.setHeader("allow", "GET, DELETE");
                return reject(405, "method_not_allowed");
            }
            return s.resume(res, req.headers["x-local-stream-offset"], reject);
        },
        close() {
            for (const s of streams.values()) {
                s.dispose();
            }
        },
    };
}
