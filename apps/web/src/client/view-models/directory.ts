import { createStore } from "zustand/vanilla";
import { type KeyStatus, keyStatus, type Member, members } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { hasCode, notice, read } from "../services/api.ts";
import { createBalance } from "./balance.ts";
import { type Query, snapshot } from "./state.ts";

type KeyQuery =
    | Exclude<Query<KeyStatus>, { readonly kind: "loading" }>
    | { readonly kind: "loading"; readonly controller: AbortController };
export type Directory = {
    readonly list: Query<readonly Member[]>;
    readonly balances: ReadonlyMap<string, ReturnType<typeof createBalance>>;
    readonly keys: ReadonlyMap<string, KeyQuery>;
};
export function createDirectory(name: string, onRefresh: (users: readonly Member[]) => void) {
    const state = createStore<Directory>(() => ({ list: { kind: "loading" }, balances: new Map(), keys: new Map() }));
    const { getState: get, setState: set } = state;
    const lifetime = new AbortController();
    let current: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function retain(allowed: ReadonlySet<string>) {
        const balances = new Map(get().balances),
            keys = new Map(get().keys);
        for (const [member, item] of balances) {
            if (!allowed.has(member)) {
                item.stop();
                balances.delete(member);
            }
        }
        for (const [member, item] of keys) {
            if (!allowed.has(member)) {
                if (item.kind === "loading") {
                    item.controller.abort();
                }
                keys.delete(member);
            }
        }
        return { balances, keys };
    }
    function stop() {
        lifetime.abort();
        current?.abort();
        clearTimeout(timer);
        retain(new Set());
    }
    async function load(changed?: string) {
        if (lifetime.signal.aborted) {
            return;
        }
        current?.abort();
        clearTimeout(timer);
        const c = new AbortController();
        current = c;
        set({ list: { kind: "loading" } });
        try {
            const users = await read(name, "/members", members, c.signal);
            if (c.signal.aborted) {
                return;
            }
            const allowed = new Set(
                users.filter((u) => u.access === "active" && u.name !== changed).map((u) => u.name),
            );
            set({ list: { kind: "ready", value: users }, ...retain(allowed) });
            onRefresh(users);
            if (users.some((row) => row.access === "disabling")) {
                timer = setTimeout(() => void load(), 60000);
            }
        } catch (error) {
            if (!c.signal.aborted) {
                set({ list: { kind: "failed", message: notice(error) } });
            }
        }
    }
    function toggleBalance(member: string) {
        if (lifetime.signal.aborted) {
            return;
        }
        const balances = new Map(get().balances);
        const item = balances.get(member);
        if (item) {
            item.stop();
            balances.delete(member);
        } else {
            const balance = createBalance(name, "/members/" + member + "/usage");
            balances.set(member, balance);
            balance.reload();
        }
        set({ balances });
    }
    async function toggleKey(member: string) {
        if (lifetime.signal.aborted) {
            return;
        }
        const keys = new Map(get().keys);
        const previous = keys.get(member);
        if (keys.delete(member)) {
            if (previous?.kind === "loading") {
                previous.controller.abort();
            }
            set({ keys });
            return;
        }
        const c = new AbortController();

        set({ keys: keys.set(member, { kind: "loading", controller: c }) });
        function publish(result: Exclude<KeyQuery, { readonly kind: "loading" }>) {
            if (!c.signal.aborted) {
                set({ keys: new Map(get().keys).set(member, result) });
            }
        }
        try {
            const result = await read(name, "/members/" + member + "/key?versioned=1", keyStatus, c.signal);
            publish({ kind: "ready", value: result });
        } catch (error) {
            if (!c.signal.aborted) {
                publish({ kind: "failed", message: hasCode(error, "unavailable") ? zh.retryKeyStatus : notice(error) });
            }
        }
    }
    return {
        state: snapshot(state),
        stop,
        load: () => void load(),
        refreshMember: (member: string) => void load(member),
        toggleBalance,
        toggleKey,
    };
}
