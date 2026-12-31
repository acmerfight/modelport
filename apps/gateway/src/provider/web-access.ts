import { createHmac } from "node:crypto";
import { accessScope, imageReceiptPath, imageScope, memberAccessPath } from "@modelport/contracts";
import { GatewayError } from "../contracts/error.ts";

export function webAccess(origin: string | undefined, management: string | undefined) {
    const url = origin && URL.parse(origin);
    if (
        !url ||
        url.href !== url.origin + "/" ||
        !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
        !management ||
        !/^mp-admin-[a-f0-9]{64}$/.test(management)
    ) {
        return undefined;
    }
    const post = async (path: string, body: string, scope: string, signal: AbortSignal, ms: number) => {
        const proof = createHmac("sha256", management).update(scope).digest("base64");
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), ms);
        try {
            const response = await fetch(new URL(path, url), {
                method: "POST",
                headers: { authorization: "Bearer " + proof, "content-type": "application/json" },
                body,
                signal: AbortSignal.any([signal, timeout.signal]),
                redirect: "error",
                cache: "no-store",
            });
            await response.body?.cancel();
            if (response.status !== 204 && response.status !== 403) {
                throw new GatewayError("member_unavailable", "Member status unavailable");
            }
            return response.status === 204;
        } finally {
            clearTimeout(timer);
        }
    };
    return {
        checkAccess: (id: number, digest: string, signal: AbortSignal) =>
            post(memberAccessPath, JSON.stringify({ id, digest }), accessScope(id, digest), signal, 3000),
        async saveImage(id: number, digest: string, attempt: string, output: readonly unknown[], signal: AbortSignal) {
            const body = JSON.stringify({ id, digest, attempt, output });
            if (Buffer.byteLength(body) > 4000000) {
                return false;
            }
            const submit = () => post(imageReceiptPath, body, imageScope(body), signal, 8000);
            // Only the attempt-bound receipt can be repeated after a lost acknowledgement.
            try {
                return await submit();
            } catch {
                signal.throwIfAborted();
                return submit();
            }
        },
    };
}
