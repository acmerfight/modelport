import type { z } from "zod";
import { createStore } from "zustand/vanilla";
import { threads } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { notice, read } from "../services/api.ts";

import { chatAddress } from "./route.ts";
import { type Query, snapshot } from "./state.ts";

type Listing = { readonly at: number; readonly items: z.infer<typeof threads> };
type Search = {
    readonly search: string;
    // 刷新失败时保留已有列表，只提示原因。
    readonly result: Query<Listing> | { readonly kind: "failed"; readonly message: string; readonly value: Listing };
    // 搜索结果不含当前对话时，顶栏仍要显示自定义标题。
    readonly names: ReadonlyMap<string, string>;
};
type Running = readonly { readonly id: string; readonly title: string }[];
const day = 86400000;

function period(updated: number, now: number) {
    const midnight = new Date(now).setHours(0, 0, 0, 0);
    if (updated >= midnight) {
        return zh.today;
    }
    if (updated >= midnight - day) {
        return zh.yesterday;
    }
    if (updated >= midnight - 7 * day) {
        return zh.week;
    }
    return updated >= midnight - 30 * day ? zh.month : zh.earlier;
}
export function threadView(
    { search, result, names }: Search,
    running: Running,
    hidden: ReadonlySet<string>,
    unread: ReadonlySet<string>,
) {
    const listing = "value" in result ? result.value : { at: 0, items: [] };
    const saved = listing.items.filter((item) => !hidden.has(item.id));
    const local = new Set(running.map((item) => item.id));
    const term = search.trim();
    // 本页发起的首轮回答尚未入库，也要能从列表回到这段对话。
    const fresh = term ? [] : running.filter((item) => !saved.some((t) => t.id === item.id));
    const entries = [
        ...fresh.map((item) => ({ ...item, pending: true, blocked: false, label: zh.today })),
        ...saved.map(({ id, title, updated, pending }) => ({
            id,
            title: names.get(id) ?? title,
            pending: pending || local.has(id),
            blocked: Boolean(pending) && !local.has(id),
            label: term ? zh.results : local.has(id) ? zh.today : period(updated, listing.at),
        })),
    ];
    return {
        search,
        unread,
        groups: [...Map.groupBy(entries, (item) => item.label)].map(([label, items]) => ({
            label,
            items: items.map((item) => ({ ...item, address: chatAddress(item.id) })),
        })),
        listStatus:
            result.kind === "failed"
                ? result.message
                : result.kind === "loading"
                  ? term
                      ? zh.searching
                      : zh.wait
                  : "",
    };
}
export type ListState = ReturnType<typeof threadView>;
export function createThreads(account: string) {
    const state = createStore<Search>(() => ({ search: "", result: { kind: "loading" }, names: new Map() }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: AbortController | undefined;
    function stop() {
        clearTimeout(timer);
        current?.abort();
    }
    function find(search: string) {
        stop();
        const c = new AbortController();
        current = c;
        const term = search.trim();
        // 刷新同一列表时保留已有结果，避免每次回答结束都闪一下。
        const previous = state.getState();
        const same = previous.search.trim() === term && "value" in previous.result;
        state.setState({ search, result: same ? previous.result : { kind: "loading" } });
        async function load() {
            try {
                const list = await read(
                    account,
                    term ? "/chats/search" : "/chats",
                    threads,
                    c.signal,
                    term ? { q: term } : undefined,
                );
                if (!c.signal.aborted) {
                    state.setState(({ names }) => ({
                        result: { kind: "ready", value: { at: Date.now(), items: list } },
                        names: new Map([...names, ...list.map((t) => [t.id, t.title] as const)]),
                    }));
                    if (list.some((t) => t.pending)) {
                        timer = setTimeout(() => void load(), 3500);
                    }
                }
            } catch (error) {
                if (!c.signal.aborted) {
                    state.setState(({ result }) => ({
                        result: {
                            kind: "failed",
                            message: notice(error),
                            ...("value" in result ? { value: result.value } : {}),
                        },
                    }));
                }
            }
        }
        if (term) {
            timer = setTimeout(() => void load(), 250);
        } else {
            void load();
        }
    }
    function name(id: string, title: string) {
        state.setState(({ names }) => ({ names: new Map(names).set(id, title) }));
    }
    return { state: snapshot(state), find, name, reload: () => find(state.getState().search), stop };
}
