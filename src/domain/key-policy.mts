import { memberError } from "../contracts/member-error.mts";
import { isRecord } from "../contracts/wire.mts";
import { meteredModel } from "./pricing.mts";

export type KeyOptions = {
    readonly days?: number;
    readonly models?: readonly string[];
    readonly defaultModel?: string;
    readonly effort?: string;
};

function modelList(value: unknown): value is readonly string[] {
    return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((m) => typeof m === "string" && meteredModel(m)) &&
        new Set(value).size === value.length
    );
}

export function readPolicy(value: unknown) {
    if (!isRecord(value)) {
        throw memberError("invalid_policy");
    }
    const { models, defaultModel, effort, expires } = value;
    if (
        (models !== null && !modelList(models)) ||
        (defaultModel !== null &&
            (typeof defaultModel !== "string" ||
                !meteredModel(defaultModel) ||
                (models && !models.includes(defaultModel)))) ||
        (effort !== null &&
            (typeof effort !== "string" ||
                !["none", "minimal", "low", "medium", "high", "xhigh", "ultra", "max"].includes(effort))) ||
        (expires !== null &&
            (typeof expires !== "number" ||
                !Number.isSafeInteger(expires) ||
                !Number.isFinite(new Date(expires).getTime())))
    ) {
        throw memberError("invalid_policy");
    }
    return { models, defaultModel, effort, expires };
}

export function issuePolicy({ days, models, defaultModel, effort }: KeyOptions, now: number) {
    if (days === undefined && models === undefined && defaultModel === undefined && effort === undefined) {
        return;
    }
    if (days !== undefined && (!Number.isSafeInteger(days) || days < 1)) {
        throw memberError("invalid_policy");
    }
    return readPolicy({
        models: models ?? null,
        defaultModel: defaultModel ?? null,
        effort: effort ?? null,
        expires: days === undefined ? null : now + days * 86400000,
    });
}
