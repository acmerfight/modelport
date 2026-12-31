import type http from "node:http";
import { zstdDecompressSync } from "node:zlib";
import { isRecord } from "../contracts/wire.ts";
import { invalid } from "../domain/api-errors.ts";
import { failure } from "../domain/streaming.ts";
import { uploadLimit } from "../service/media.ts";

const jsonLimit = 8 * 1024 * 1024;
const admissionBudget = 32 * 1024 * 1024;
const maxReaders = 48;

function decompress(raw: Buffer) {
    try {
        return zstdDecompressSync(raw, { maxOutputLength: jsonLimit });
    } catch (e) {
        if (e instanceof Error && "code" in e && e.code === "ERR_BUFFER_TOO_LARGE") {
            invalid("request_too_large", null, 413);
        }
        invalid("invalid_json");
    }
}
function jsonObject(content: Buffer) {
    let body: unknown;
    try {
        body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(content));
    } catch {
        invalid("invalid_json");
    }
    if (!isRecord(body)) {
        invalid("invalid_json");
    }
    return body;
}

// Count JSON retained by readers and queued requests per Gateway. Uploads still
// wait for a scheduler slot before buffering. Never skip validation under load.
export function requestBodies() {
    let buffered = 0;
    let readers = 0;
    return function requestBody(req: http.IncomingMessage, upload: boolean) {
        let held = 0;
        function retain(size: number) {
            if (buffered - held + size > admissionBudget) {
                throw failure("gateway_busy", 429);
            }
            buffered += size - held;
            held = size;
        }
        function release() {
            buffered -= held;
            held = 0;
        }

        const limit = upload ? uploadLimit : jsonLimit;
        const bytes = Number(req.headers["content-length"]);
        if (bytes > limit) {
            invalid("request_too_large", null, 413);
        }
        async function read() {
            const chunks = [];
            let size = 0;
            for await (const chunk of req.iterator({ destroyOnReturn: false })) {
                size += chunk.length;
                if (size > limit) {
                    invalid("request_too_large", null, 413);
                }
                if (!upload) {
                    retain(size);
                }
                chunks.push(chunk);
            }
            return Buffer.concat(chunks);
        }
        async function parse() {
            const encoding = req.headers["content-encoding"] ?? "identity";
            if (encoding !== "identity" && encoding !== "zstd") {
                throw failure("unsupported_encoding", 415);
            }
            if (readers >= maxReaders) {
                throw failure("gateway_busy", 429);
            }
            readers++;
            try {
                const raw = await read();
                const content = encoding === "zstd" ? decompress(raw) : raw;
                retain(content.byteLength);
                return { input: jsonObject(content), bytes: content.byteLength };
            } finally {
                readers--;
            }
        }
        return { read, parse, release };
    };
}
