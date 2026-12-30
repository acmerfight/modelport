import type { z } from "zod";
import { createStore } from "zustand/vanilla";
import { threads } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { notice, read } from "../services/api.ts";

export type ListState = {
    readonly search: string;
    readonly list: z.infer<typeof threads>;
    readonly listStatus: string;
};
export function createThreads(name: string) {
    const state = createStore<ListState>(() => ({ search: "", list: [], listStatus: zh.wait }));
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
        state.setState({ search, listStatus: term ? zh.searching : zh.wait });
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
                    state.setState({ list, listStatus: "" });
                }
            } catch (error) {
                if (!c.signal.aborted) {
                    state.setState({ listStatus: notice(error) });
                }
            }
        }
        if (term) {
            timer = setTimeout(() => void load(), 250);
        } else {
            void load();
        }
    }
    return { state, find, reload: () => find(state.getState().search), stop };
}
