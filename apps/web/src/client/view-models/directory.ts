import { createStore } from "zustand/vanilla";
import { keyStatus, type Member, members } from "../../shared/contracts/api.ts";
import { notice, read } from "../services/api.ts";
import { createBalance } from "./balance.ts";
import { type Query, snapshot } from "./state.ts";

export type Directory = {
    readonly list: Query<readonly Member[]>;
    readonly balances: ReadonlyMap<string, ReturnType<typeof createBalance>>;
    readonly keys: ReadonlyMap<string, Query<boolean>>;
};
export function createDirectory(name: string, onRefresh: (users: readonly Member[]) => void) {
    const state = createStore<Directory>(() => ({ list: { kind: "loading" }, balances: new Map(), keys: new Map() }));
    const { getState: get, setState: set } = state;
    const queries = new Map<string, AbortController>();
    let current: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function clearDetails() {
        for (const item of get().balances.values()) {
            item.stop();
        }
        for (const item of queries.values()) {
            item.abort();
        }
        queries.clear();
    }
    function stop() {
        current?.abort();
        clearTimeout(timer);
        clearDetails();
    }
    async function load() {
        stop();
        const c = new AbortController();
        current = c;
        set({ list: { kind: "loading" }, balances: new Map(), keys: new Map() });
        try {
            const users = await read(name, "/members", members, c.signal);
            if (c.signal.aborted) {
                return;
            }
            set({ list: { kind: "ready", value: users } });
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
        const keys = new Map(get().keys);
        if (keys.delete(member)) {
            queries.get(member)?.abort();
            queries.delete(member);
            set({ keys });
            return;
        }
        const c = new AbortController();
        queries.set(member, c);
        set({ keys: keys.set(member, { kind: "loading" }) });
        function publish(result: Query<boolean>) {
            if (!c.signal.aborted) {
                queries.delete(member);
                set({ keys: new Map(get().keys).set(member, result) });
            }
        }
        try {
            const result = await read(name, "/members/" + member + "/key", keyStatus, c.signal);
            publish({ kind: "ready", value: result.api });
        } catch (error) {
            if (!c.signal.aborted) {
                publish({ kind: "failed", message: notice(error) });
            }
        }
    }
    return { state: snapshot(state), stop, load: () => void load(), toggleBalance, toggleKey };
}
