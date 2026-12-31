import type { z } from "zod";
import { createStore } from "zustand/vanilla";
import { threads } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { notice, read } from "../services/api.ts";

import { type Query, snapshot } from "./state.ts";

type Search = { readonly search: string; readonly result: Query<z.infer<typeof threads>> };
export function threadView({ search, result }: Search) {
    return {
        search,
        list: result.kind === "ready" ? result.value : [],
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
        state.setState({ search, result: { kind: "loading" } });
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
