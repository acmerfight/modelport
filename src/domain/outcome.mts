import type { Usage } from "./pricing.mts";

type Result = {
    readonly provider: "running" | "completed" | "incomplete" | "skipped" | undefined;
    readonly status: string;
    readonly attempted: boolean;
    readonly dispatched: boolean;
    readonly events: number;
    readonly error?: string;
    readonly usage?: Usage | null;
};
function usageState({ usage, attempted }: Result, rejected: boolean) {
    if (usage?.inconsistent) {
        return "pending";
    }
    if (usage?.total != null && usage.input != null && usage.output != null && usage.cached != null) {
        return "reported";
    }
    if (!attempted) {
        return "not_sent";
    }
    return rejected ? "rejected" : "pending";
}

export function classifyResult(result: Result) {
    const { provider, status, events, usage, error, dispatched } = result;
    const completed = provider === "completed" || provider === "incomplete";
    const rejected = !events && ["400", "401", "403", "404", "413", "422", "429"].includes(status);
    const overload = provider === "running" && ["429", "503", "504"].includes(status);
    const unsent = !dispatched || provider === "skipped" || rejected;
    const free =
        rejected ||
        (usage != null && status !== "completed" && status !== "incomplete") ||
        error === "account_changed" ||
        error === "upstream_authentication_failed";
    // Missing usage keeps the token reservation and sends the debit for review.
    let tokens: number | undefined;
    if (unsent) {
        tokens = 0;
    } else if (completed && usage?.total != null && !usage.inconsistent) {
        tokens =
            usage.total + (usage.imageInput ?? 0) + (usage.imageSource === "included" ? 0 : (usage.imageTokens ?? 0));
    }
    return { completed, overload, free, tokens, usageState: usageState(result, rejected) };
}
