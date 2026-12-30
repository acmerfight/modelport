import type { z } from "zod";
import type { Actor, Settings, Store } from "../contracts/ports.ts";
import { Fault } from "../domain/error.ts";
import { digest, reveal } from "../domain/secrets.ts";

export function parse<T>(schema: z.ZodType<T>, value: unknown) {
    const result = schema.safeParse(value);
    if (!result.success) {
        throw new Fault(400, "invalid");
    }
    return result.data;
}
export function role(a: Actor, admin: boolean) {
    if (a.admin !== admin) {
        throw new Fault(403, "forbidden");
    }
}
export function access(store: Store, config: Settings) {
    const stamp = () => digest(config.secret + "\n" + config.admin);
    async function limit(scope: string, max: number) {
        if (!(await store.limit(await digest(scope), max))) {
            throw new Fault(429, "busy");
        }
    }
    async function secret(a: Actor, name: string) {
        const encrypted = await store.binding(a, name);
        if (!encrypted) {
            throw new Fault(403, "forbidden");
        }
        return reveal(config.secret, name, encrypted);
    }
    async function readPlan<T>(a: Actor, name: string, query: (key: string) => Promise<T>) {
        const binding = await store.binding(a, name);
        if (!binding) {
            throw new Fault(403, "forbidden");
        }
        const data = await query(await reveal(config.secret, name, binding));
        const current = await store.binding(a, name);
        if (!current) {
            throw new Fault(401, "login_required");
        }
        if (binding !== current) {
            throw new Fault(409, "plan_changed");
        }
        return data;
    }
    return { stamp, limit, secret, readPlan };
}
export type Access = ReturnType<typeof access>;
