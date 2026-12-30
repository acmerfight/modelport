import { createStore } from "zustand/vanilla";
import { type Catalog, catalogResult, modelGrant, type Preference } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { notice, read, request } from "../services/api.ts";

import { type Query, snapshot } from "./state.ts";
export type ModelState = {
    readonly result: Query<Catalog>;
    readonly preferenceError: string;
};
export function modelView({ result, preferenceError }: ModelState) {
    return {
        catalog: result.kind === "ready" ? result.value.items : [],
        modelError: result.kind === "failed" ? result.message : "",
        preferenceError,
    };
}
function withPreference(catalog: Catalog, change: Preference): Catalog {
    return {
        selected: change.model,
        items: catalog.items.map((item) => {
            const selected = item.id === change.model;
            const preferred_effort =
                selected && change.reasoning_effort !== undefined
                    ? (change.reasoning_effort ?? undefined)
                    : item.preferred_effort;
            return { ...item, preferred_effort };
        }),
    };
}
export function selectedModel(state: ModelState, previous: string | undefined) {
    const { catalog } = modelView(state);
    const preferred = state.result.kind === "ready" ? (state.result.value.selected ?? previous) : previous;
    const model = catalog.find((item) => item.id === preferred) ?? catalog[0];
    const level = model?.reasoning_efforts.find((v) => v === model.preferred_effort && v !== model.default_effort);
    return { model, level, selected: model?.id ?? "" };
}
export function createModels(name: string) {
    const state = createStore<ModelState>(() => ({ result: { kind: "loading" }, preferenceError: "" }));
    const lifetime = new AbortController();
    let current: AbortController | undefined;
    let writes = Promise.resolve();
    async function load() {
        if (lifetime.signal.aborted) {
            return;
        }
        current?.abort();
        const c = new AbortController();
        current = c;
        state.setState({ result: { kind: "loading" } });
        try {
            await writes;
            c.signal.throwIfAborted();
            const catalog = await read(name, "/models?details=1", catalogResult, c.signal);
            if (!c.signal.aborted) {
                state.setState({
                    result: catalog.items.length
                        ? { kind: "ready", value: catalog }
                        : { kind: "failed", message: zh.modelFail },
                });
            }
        } catch (e) {
            if (!c.signal.aborted) {
                state.setState({ result: { kind: "failed", message: notice(e) } });
            }
        }
    }
    function prefer(change: Preference) {
        const { result } = state.getState();
        if (result.kind !== "ready" || lifetime.signal.aborted) {
            return;
        }
        if (modelGrant(result.value.items, change.model, change.reasoning_effort).kind !== "granted") {
            return;
        }
        state.setState({ result: { kind: "ready", value: withPreference(result.value, change) } });
        // 快速切换时按操作顺序写入，退出前等最后一次保存完成。
        const { signal } = lifetime;
        writes = writes.then(async () => {
            if (signal.aborted) {
                return;
            }
            try {
                await request(name, "/preferences", change, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
                if (!signal.aborted) {
                    state.setState({ preferenceError: "" });
                }
            } catch {
                if (!signal.aborted) {
                    state.setState({ preferenceError: zh.preferenceFailed });
                }
            }
        });
    }
    return {
        state: snapshot(state),
        prefer,
        reload: () => void load(),
        afterSave(leave: () => void) {
            void writes.then(() => {
                if (!lifetime.signal.aborted) {
                    leave();
                }
            });
        },
        stop() {
            current?.abort();
            lifetime.abort();
        },
    };
}
