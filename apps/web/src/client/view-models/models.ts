import { createStore } from "zustand/vanilla";
import { catalogResponse, type ModelDetails, type Preference } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { notice, read, request } from "../services/api.ts";

export type ModelState = {
    readonly catalog: ModelDetails[];
    readonly choice: string;
    readonly modelError: string;
    readonly preferenceError: string;
};
export function selectedModel({ catalog, choice }: ModelState, previous: string | undefined) {
    const preferred = choice || catalog.find((item) => item.selected)?.id || previous;
    const model = catalog.find((item) => item.id === preferred) ?? catalog[0];
    const level = model?.reasoning_efforts.find((v) => v === model.preferred_effort && v !== model.default_effort);
    return { model, level, selected: model?.id ?? "" };
}
export function createModels(name: string) {
    const state = createStore<ModelState>(() => ({ catalog: [], choice: "", modelError: "", preferenceError: "" }));
    const lifetime = new AbortController();
    let current: AbortController | undefined;
    let writes = Promise.resolve();
    async function load() {
        current?.abort();
        const c = new AbortController();
        current = c;
        state.setState({ modelError: "" });
        try {
            const catalog = await read(name, "/models?details=1", catalogResponse, c.signal);
            if (!c.signal.aborted) {
                state.setState({ catalog, modelError: catalog.length ? "" : zh.modelFail });
            }
        } catch (e) {
            if (!c.signal.aborted) {
                state.setState({ modelError: notice(e) });
            }
        }
    }
    function prefer(change: Preference) {
        const { reasoning_effort: effort, model } = change;
        state.setState(({ catalog }) => ({
            choice: model,
            catalog:
                effort === undefined
                    ? catalog
                    : catalog.map((item) =>
                          item.id === model ? { ...item, preferred_effort: effort ?? undefined } : item,
                      ),
        }));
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
        state,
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
