import { createHmac } from "node:crypto";
import { accessScope, memberAccessPath } from "@modelport/contracts";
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
    const endpoint = new URL(memberAccessPath, url);
    return async (id: number, digest: string, signal: AbortSignal) => {
        const proof = createHmac("sha256", management).update(accessScope(id, digest)).digest("base64");
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), 3000);
        try {
            const response = await fetch(endpoint, {
                method: "POST",
                headers: { authorization: "Bearer " + proof, "content-type": "application/json" },
                body: JSON.stringify({ id, digest }),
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
}
