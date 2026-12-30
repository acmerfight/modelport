import { nameSchema, preference } from "../../shared/contracts/api.ts";
import type { Actor, Provider, Store } from "../contracts/ports.ts";
import { Fault } from "../domain/error.ts";

import { type Access, parse, role } from "./access.ts";
export function models(store: Store, port: Provider, { readPlan }: Access) {
    async function catalog(key: string, signal: AbortSignal, details: boolean) {
        const [info, listed, profiles] = await Promise.all([
            port.usage(key, signal),
            port.models(key, signal),
            details ? port.capabilities(key, signal) : [],
        ]);
        const granted = info.allowed_models;
        const ids = info.default_model ? [info.default_model, ...listed] : listed;
        const allowed = [...new Set(ids)].filter((id) => listed.includes(id) && (!granted || granted.includes(id)));
        const choices = allowed.map((id) => {
            const profile = profiles.find((item) => item.id === id);
            const levels = [...new Set(profile?.reasoning_efforts)];
            const preferred = info.default_effort ?? profile?.default_effort;
            return {
                id,
                hosted_tools: profile?.hosted_tools,
                reasoning_efforts: levels,
                default_effort: levels.find((level) => level === preferred) ?? null,
            };
        });
        return { info, allowed, choices };
    }
    return {
        catalog,
        async usage(a: Actor, signal: AbortSignal, member?: string) {
            role(a, member !== undefined);
            const name = member === undefined ? a.name : parse(nameSchema, member);
            return readPlan(a, name, (key) => port.usage(key, signal));
        },
        async models(a: Actor, signal: AbortSignal, details: boolean) {
            role(a, false);
            const [{ allowed, choices }, saved] = await readPlan(a, a.name, (key) =>
                Promise.all([catalog(key, signal, details), details ? store.preferences(a) : null]),
            );
            if (!saved) {
                return allowed;
            }
            return choices.map((item) => ({
                ...item,
                selected: item.id === saved.model || undefined,
                preferred_effort: item.reasoning_efforts.find((v) => v === saved.efforts?.[item.id]),
            }));
        },
        async prefer(a: Actor, body: unknown) {
            role(a, false);
            const change = parse(preference, body);
            if (!(await store.prefer(a, change))) {
                throw new Fault(401, "login_required");
            }
        },
    };
}
