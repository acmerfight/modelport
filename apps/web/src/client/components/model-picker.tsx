import { zh } from "../../shared/locale/zh.ts";
import type { ChatView } from "../view-models/chat.ts";
import { Choice } from "./choice.tsx";
import { modelLabel } from "./common.tsx";
import { EffortPicker } from "./effort.tsx";

export function ModelPicker({ state, locked }: { readonly state: ChatView["models"]; readonly locked: boolean }) {
    const { catalog, selected, level, model, modelError, chooseModel, chooseEffort, reload } = state;
    if (modelError) {
        return (
            <button type="button" className="retry" onClick={reload}>
                {zh.reloadModels}
            </button>
        );
    }
    const label = selected ? modelLabel(selected) : zh.loadingModels;
    return (
        <>
            <Choice
                kind="model"
                name={zh.pick}
                description={catalog.length === 1 ? zh.oneModel : undefined}
                value={selected}
                options={catalog.map(({ id }) => ({ value: id, label: modelLabel(id) }))}
                disabled={locked || !catalog.length}
                onChange={chooseModel}
            >
                <span className="fullLabel">{label}</span>
                <span className="shortLabel">{label.replace(/^GPT-/, "")}</span>
            </Choice>
            {model && model.reasoning_efforts.length > 0 && (
                <EffortPicker model={model} level={level} locked={locked} onChange={chooseEffort} />
            )}
        </>
    );
}
