import { timingSafeEqual } from "node:crypto";
import type http from "node:http";
import { isFailure, reply } from "./reply.ts";
import type { Reject, ServerOptions } from "./types.ts";
export async function manage(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    reject: Reject,
    local: boolean,
    { token, monthly, managementKey }: Pick<ServerOptions, "token" | "monthly" | "managementKey">,
) {
    if (!monthly || !managementKey || !/^mp-admin-[a-f0-9]{64}$/.test(managementKey) || managementKey === token) {
        return reject(404, "unknown_endpoint");
    }
    const credential = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from("Bearer " + managementKey);
    if (!local || credential.length !== expected.length || !timingSafeEqual(credential, expected)) {
        return reject(401, "invalid_api_key");
    }
    if (req.method !== "POST" || req.headers["content-type"]?.split(";")[0] !== "application/json") {
        return reject(400, "invalid_request");
    }
    try {
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const part of req) {
            bytes += part.length;
            if (bytes > 2048) {
                return reject(413, "request_too_large");
            }
            chunks.push(part);
        }
        const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        return reply(res, 200, monthly.manage(data));
    } catch (e) {
        const code = isFailure(e) ? e.code : undefined;
        if (code === "member_exists" || code === "unknown_member") {
            return reject(409, "member_conflict");
        }
        if (e instanceof SyntaxError || code === "invalid_limits" || code === "invalid_email") {
            return reject(400, "invalid_request");
        }
        return reject(503, "ledger_unavailable");
    }
}
