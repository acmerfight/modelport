// Codex represents Standard by omitting the override. The public Responses API
// needs an explicit default so it cannot inherit a paid project preference.
export const standardTier = "default";
export const tierError = "unsupported_service_tier";

type Selection = {
    readonly service_tier?: unknown;
    readonly speed?: unknown;
};

export function unsupportedTier({ service_tier: tier, speed }: Selection, messages = false) {
    if (tier !== undefined && tier !== standardTier && tier !== "auto" && !(messages && tier === "standard_only")) {
        return "service_tier";
    }
    if (speed !== undefined && !(messages && speed === "standard")) {
        return "speed";
    }
    return undefined;
}
