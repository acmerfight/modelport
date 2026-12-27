import type { Report } from "../../src/http/server.mts";

export function expectValue<T>(value: T | undefined | null): T {
    if (value == null) {
        throw Error("Missing acceptance data");
    }
    return value;
}
export type Run = Report & {
    readonly turn: number;
    readonly kind: string;
    readonly textMs?: number;
    readonly compact?: boolean;
    readonly images?: number;
    readonly maxGap?: number;
    readonly deltas?: number;
    readonly returned?: string;
    readonly textDeltas?: number;
    readonly maxGapMs?: number;
};
export function measuredCost(usage: Report["usage"] | undefined) {
    if (usage?.input == null || usage.cached == null || usage.output == null) {
        throw Error("Missing usage");
    }
    return (usage.input - usage.cached) * 800 + usage.cached * 40 + usage.output * 4000;
}
