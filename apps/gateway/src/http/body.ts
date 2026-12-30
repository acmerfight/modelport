import type http from "node:http";
import { zstdDecompressSync } from "node:zlib";
import { isRecord } from "../contracts/wire.ts";
import { invalid } from "../domain/api-errors.ts";
import { failure } from "../domain/streaming.ts";
import { uploadLimit } from "../service/media.ts";
export function requestBody(req: http.IncomingMessage, upload: boolean) {
    const limit = upload ? uploadLimit : 8 * 1024 * 1024;
    const bytes = Number(req.headers["content-length"]);
    if (bytes > limit) {
        invalid("request_too_large", null, 413);
    }
    async function read() {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
            size += chunk.length;
            if (size > limit) {
                throw Object.assign(Error(), { status: 413 });
            }
            chunks.push(chunk);
        }
        return Buffer.concat(chunks);
    }
    async function parse() {
        let body: unknown;
        const encoding = req.headers["content-encoding"] ?? "identity";
        if (!["identity", "zstd"].includes(encoding)) {
            throw failure("unsupported_encoding", 415);
        }
        const raw = await read();
        try {
            const content = encoding === "zstd" ? zstdDecompressSync(raw, { maxOutputLength: 8 * 1024 * 1024 }) : raw;
            body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(content));
        } catch (e) {
            if (e instanceof Error && "code" in e && e.code === "ERR_BUFFER_TOO_LARGE") {
                invalid("request_too_large", null, 413);
            }
            invalid("invalid_json");
        }
        if (!isRecord(body)) {
            invalid("invalid_json");
        }
        return body;
    }
    return { read, parse, bytes };
}
