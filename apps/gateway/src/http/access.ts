import { timingSafeEqual } from "node:crypto";

import type { ServerOptions } from "./types.ts";
export function accessControl({ token, monthly }: Pick<ServerOptions, "token" | "monthly">) {
    const secret = Buffer.from("Bearer " + token);
    return (header?: string) => {
        header = header?.replace(/^Bearer +/i, "Bearer ");
        const auth = Buffer.from(header ?? "");
        if (auth.length === secret.length && timingSafeEqual(auth, secret)) {
            return { identity: "owner" as const, policy: undefined };
        }
        return monthly?.resolveKey(header) ?? null;
    };
}
