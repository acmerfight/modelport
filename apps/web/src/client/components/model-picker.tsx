import { ChevronDown } from "lucide-react";
import { zh } from "../../shared/locale/zh.ts";
import type { ChatView } from "../view-models/chat.ts";
import { modelLabel } from "./common.tsx";
import { EffortPicker } from "./effort.tsx";
export function ModelPicker({ state, locked }: { readonly state: ChatView["models"]; readonly locked: boolean }) {
    const { catalog, selected, level, model, modelError, chooseModel, chooseEffort, reload } = state;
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
                        onChange={(e) => chooseModel(e.target.value)}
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
                <EffortPicker model={model} level={level} locked={locked} onChange={chooseEffort} />
            )}
        </>
    );
}
