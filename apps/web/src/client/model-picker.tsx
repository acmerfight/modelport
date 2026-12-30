import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { catalogResponse, type ModelDetails, type Preference } from "../shared/contracts/api.ts";
import { zh } from "../shared/locale/zh.ts";
import { notice, read, request } from "./api.ts";
import { modelLabel } from "./common.tsx";
import { EffortPicker } from "./effort.tsx";

export function useModels(name: string, previous: string | undefined, fail: (value: string) => void) {
    const [catalog, provide] = useState<ModelDetails[]>([]),
        [preferenceError, reportPreference] = useState(""),
        [choice, pick] = useState(""),
        [modelError, modelFail] = useState(""),
        [catalogVersion, reloadCatalog] = useState(0);
    const preferred = choice || catalog.find((item) => item.selected)?.id || previous;
    const model = catalog.find((item) => item.id === preferred) ?? catalog[0];
    const selected = model?.id ?? "";
    const level = model?.reasoning_efforts.find((v) => v === model.preferred_effort && v !== model.default_effort);
    const catalogUrl = "/models?details=1&revision=" + catalogVersion;
    const writes = useRef(Promise.resolve());
    useEffect(() => {
        const c = new AbortController();
        void read(name, catalogUrl, catalogResponse, c.signal)
            .then((data) => {
                if (!c.signal.aborted) {
                    provide(data);
                    modelFail(data.length ? "" : zh.modelFail);
                }
            })
            .catch((e) => {
                if (!c.signal.aborted) {
                    modelFail(notice(e));
                }
            });
        return () => c.abort();
    }, [name, catalogUrl]);
    function prefer(change: Preference) {
        if (change.model !== selected) {
            fail("");
        }
        pick(change.model);
        if (change.reasoning_effort !== undefined) {
            provide((items) =>
                items.map((item) =>
                    item.id === change.model
                        ? { ...item, preferred_effort: change.reasoning_effort ?? undefined }
                        : item,
                ),
            );
        }
        // 快速切换时按操作顺序写入，退出前等最后一次保存完成。
        writes.current = writes.current.then(async () => {
            try {
                await request(name, "/preferences", change, AbortSignal.timeout(5000));
                reportPreference("");
            } catch {
                reportPreference(zh.preferenceFailed);
            }
        });
    }
    function reload() {
        modelFail("");
        reloadCatalog((v) => v + 1);
    }
    return {
        model,
        level,
        selected,
        modelError,
        preferenceError,
        catalog,
        prefer,
        reload,
        afterSave: (leave: () => void) => void writes.current.then(leave),
    };
}
export function ModelPicker({ state, locked }: { state: ReturnType<typeof useModels>; locked: boolean }) {
    const { catalog, selected, level, model, modelError, prefer, reload } = state;
    return (
        <>
            {modelError ? (
                <button type="button" className="retry" onClick={reload}>
                    {zh.reloadModels}
                </button>
            ) : (
                <label className="picker" title={catalog.length === 1 ? zh.oneModel : zh.pick}>
                    {selected && (
                        <span className="compactModel" aria-hidden="true">
                            {modelLabel(selected).replace(/^GPT-/, "")}
                        </span>
                    )}
                    <select
                        value={selected}
                        aria-label={zh.pick}
                        disabled={locked || !catalog.length}
                        onChange={(e) => prefer({ model: e.target.value })}
                    >
                        {!catalog.length && <option value="">{zh.loadingModels}</option>}
                        {catalog.map(({ id: m }) => (
                            <option key={m} value={m} title={m}>
                                {modelLabel(m)}
                            </option>
                        ))}
                    </select>
                    <ChevronDown />
                </label>
            )}
            {!modelError && model && model.reasoning_efforts.length > 0 && (
                <EffortPicker
                    model={model}
                    level={level}
                    locked={locked}
                    onChange={(value) =>
                        prefer({
                            model: selected,
                            reasoning_effort: value && value !== model.default_effort ? value : null,
                        })
                    }
                />
            )}
        </>
    );
}
