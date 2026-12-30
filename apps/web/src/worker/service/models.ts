import { nameSchema, preference } from "../../shared/contracts/api.ts";
import type { Actor, Provider, Store } from "../contracts/ports.ts";
import { availableModels } from "../domain/catalog.ts";
import { Fault } from "../domain/error.ts";

import { type Access, parse, role } from "./access.ts";
export function models(store: Store, port: Provider, { readPlan }: Access) {
    async function catalog(key: string, signal: AbortSignal, details: boolean) {
        signal.throwIfAborted();
        const group = new AbortController();
        const child = AbortSignal.any([signal, group.signal]);
        try {
            const [info, listed, profiles] = await Promise.all([
                port.usage(key, child),
                port.models(key, child),
                details ? port.capabilities(key, child) : [],
            ]);
            signal.throwIfAborted();
            return { info, choices: availableModels(info, listed, profiles) };
        } finally {
            group.abort();
        }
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
            const [{ choices }, saved] = await readPlan(a, a.name, (key) =>
                Promise.all([catalog(key, signal, details), details ? store.preferences(a) : null]),
            );
            if (!saved) {
                return choices.map((item) => item.id);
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
