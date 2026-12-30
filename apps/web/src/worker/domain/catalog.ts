import type { ModelDetails, Usage } from "../../shared/contracts/api.ts";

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
            hosted_tools: profile?.hosted_tools,
            reasoning_efforts: levels,
            default_effort: levels.find((level) => level === preferred) ?? null,
        };
    });
}
