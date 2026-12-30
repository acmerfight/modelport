import { memberError } from "../contracts/member-error.ts";
import { defaultCapacity } from "./concurrency.ts";
import type { Usage } from "./pricing.ts";
import { unit } from "./pricing.ts";

export type Limits = { readonly points?: number; readonly concurrency?: number };

export function checkedAllowance({ points, concurrency }: Limits) {
    if (
        (points !== undefined &&
            (!Number.isSafeInteger(points) || points < 1 || !Number.isSafeInteger(points * unit))) ||
        (concurrency !== undefined &&
            (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > defaultCapacity))
    ) {
        throw memberError("invalid_limits");
    }
    return points === undefined ? undefined : points * unit;
}

export function address(raw: unknown) {
    if (typeof raw !== "string") {
        throw memberError("invalid_email");
    }
    const email = raw.trim().toLowerCase();
    const [local, domain, ...tail] = email.split("@");
    if (
        email.length > 254 ||
        !local ||
        local.length > 64 ||
        !/^[a-z0-9_+%'-]+(?:\.[a-z0-9_+%'-]+)*$/.test(local) ||
        !domain ||
        tail.length ||
        !/[.][a-z]{2,63}$/.test(domain) ||
        !domain.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
    ) {
        throw memberError("invalid_email");
    }
    return email;
}
export function verifiedUsage(value: object): Usage {
    if (!("input" in value) || !("cached" in value) || !("output" in value)) {
        throw memberError("invalid_usage");
    }
    const { input, cached, output } = value;
    if (typeof input !== "number" || typeof cached !== "number" || typeof output !== "number") {
        throw memberError("invalid_usage");
    }
    const keys = Object.keys(value);
    if (keys.length === 3) {
        return { input, cached, output };
    }
    if (
        keys.length === 7 &&
        "images" in value &&
        "imageInput" in value &&
        "imageTokens" in value &&
        "imageSource" in value
    ) {
        const { images, imageInput, imageTokens, imageSource } = value;
        if (
            typeof images === "number" &&
            Number.isSafeInteger(images) &&
            images > 0 &&
            typeof imageInput === "number" &&
            typeof imageTokens === "number" &&
            imageTokens > 0 &&
            (imageSource === "included" || imageSource === "reported")
        ) {
            return { input, cached, output, images, imageInput, imageTokens, imageSource };
        }
    }
    throw memberError("invalid_usage");
}
