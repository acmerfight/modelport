import type { Catalog, Effort, ModelDetails, Preferences, Usage } from "../../shared/contracts/api.ts";
import { modelGrant, offeredEffort } from "../../shared/contracts/api.ts";

import { Fault } from "./error.ts";
export function availableModels(info: Usage, listed: readonly string[], profiles: readonly ModelDetails[]) {
    const granted = info.allowed_models;
    const ids = info.default_model ? [info.default_model, ...listed] : listed;
    const allowed = [...new Set(ids)].filter((id) => listed.includes(id) && (!granted || granted.includes(id)));
    return allowed.map((id) => {
        const profile = profiles.find((item) => item.id === id);
        const levels = [...new Set(profile?.reasoning_efforts)];
        const preferred = info.default_effort ?? profile?.default_effort;
        return {
            id,
            images: profile?.images,
            hosted_tools: profile?.hosted_tools,
            reasoning_efforts: levels,
            default_effort: offeredEffort(levels, preferred) ?? null,
        };
    });
}

export function requireModel(
    choices: readonly ModelDetails[],
    model: string | undefined,
    effort: Effort | null | undefined,
) {
    const decision = modelGrant(choices, model, effort);
    switch (decision.kind) {
        case "model":
            throw new Fault(403, decision.kind);
        case "effort":
            throw new Fault(400, decision.kind);
        case "granted":
            return decision.choice;
    }
}

export function savedCatalog(choices: readonly ModelDetails[], saved: Preferences): Catalog {
    return {
        selected: choices.find((item) => item.id === saved.model)?.id ?? null,
        items: choices.map((item) => ({
            ...item,
            preferred_effort: offeredEffort(item.reasoning_efforts, saved.efforts?.[item.id]),
        })),
    };
}
