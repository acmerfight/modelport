import type { z } from "zod";
import { createStore } from "zustand/vanilla";
import { threads } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { notice, read } from "../services/api.ts";

import { type Query, snapshot } from "./state.ts";

type Search = { readonly search: string; readonly result: Query<z.infer<typeof threads>> };
type Running = readonly { readonly id: string; readonly title: string }[];
export function threadView({ search, result }: Search, running: Running) {
    const saved = result.kind === "ready" ? result.value : [];
    const local = new Set(running.map((item) => item.id));
    // 本页发起的首轮回答尚未入库，也要能从列表回到这段对话。
    const fresh = search.trim() ? [] : running.filter((item) => !saved.some((t) => t.id === item.id));
    return {
        search,
        list: [
            ...fresh.map((item) => ({ ...item, pending: true, blocked: false })),
            ...saved.map((t) => {
                const pending = t.pending || local.has(t.id);
                return { id: t.id, title: t.title, pending, blocked: pending && !local.has(t.id) };
            }),
        ],
        listStatus:
            result.kind === "failed"
                ? result.message
                : result.kind === "loading"
                  ? search.trim()
                      ? zh.searching
                      : zh.wait
                  : "",
    };
}
export type ListState = ReturnType<typeof threadView>;
export function createThreads(name: string) {
    const state = createStore<Search>(() => ({ search: "", result: { kind: "loading" } }));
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
        const same = previous.search.trim() === term && previous.result.kind === "ready";
        state.setState({ search, result: same ? previous.result : { kind: "loading" } });
        async function load() {
            try {
                const list = await read(
                    name,
                    term ? "/chats/search" : "/chats",
                    threads,
                    c.signal,
                    term ? { q: term } : undefined,
                );
                if (!c.signal.aborted) {
                    state.setState({ result: { kind: "ready", value: list } });
                    if (list.some((t) => t.pending)) {
                        timer = setTimeout(() => void load(), 3500);
                    }
                }
            } catch (error) {
                if (!c.signal.aborted) {
                    state.setState({ result: { kind: "failed", message: notice(error) } });
                }
            }
        }
        if (term) {
            timer = setTimeout(() => void load(), 250);
        } else {
            void load();
        }
    }
    return { state: snapshot(state), find, reload: () => find(state.getState().search), stop };
}
