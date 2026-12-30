import type http from "node:http";

export function isFailure(value: unknown): value is Error & {
    readonly code?: string;
    readonly status?: number;
    readonly until?: number;
    readonly inferenceNotSent?: boolean;
} {
    return (
        value instanceof Error &&
        (!("code" in value) || typeof value.code === "string") &&
        (!("status" in value) || typeof value.status === "number") &&
        (!("until" in value) || value.until === undefined || typeof value.until === "number") &&
        (!("inferenceNotSent" in value) || typeof value.inferenceNotSent === "boolean")
    );
}

export function reply(res: http.ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
}
