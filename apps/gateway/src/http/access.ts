import { timingSafeEqual } from "node:crypto";

import type { ServerOptions } from "./types.ts";
export function accessControl({
    token,
    monthly,
    checkAccess,
}: Pick<ServerOptions, "token" | "monthly" | "checkAccess">) {
    const secret = Buffer.from("Bearer " + token);
    const identify = (header?: string) => {
        header = header?.replace(/^Bearer +/i, "Bearer ");
        const auth = Buffer.from(header ?? "");
        if (auth.length === secret.length && timingSafeEqual(auth, secret)) {
            return { identity: "owner" as const, policy: undefined };
        }
        return monthly?.resolveKey(header) ?? null;
    };
    // A lost disable request leaves the local ledger valid until the next retry.
    const checkMember = async (
        header: string | undefined,
        identity: number | string,
        signal: AbortSignal,
    ): Promise<401 | 503 | undefined> => {
        if (typeof identity !== "number" || !monthly) {
            return;
        }
        try {
            const digest = monthly.webBinding(identity);
            if (!digest) {
                return;
            }
            if (!checkAccess) {
                return 503;
            }
            if (!(await checkAccess(identity, digest, signal)) || identify(header)?.identity !== identity) {
                return 401;
            }
            return undefined;
        } catch {
            return 503;
        }
    };
    return { identify, checkMember };
}
