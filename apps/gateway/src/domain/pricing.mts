import { failure } from "../streaming.mts";

export const unit = 1_000_000;
export const plan = Object.freeze({ price_fen: 9900, currency: "CNY", points: 1000 });
// Micro-points per token, [uncached, cached, output]. Never use floats for debits.
export type Usage = {
    readonly input?: number | null;
    readonly output?: number | null;
    readonly cached?: number | null;
    readonly total?: number | null;
    readonly inconsistent?: boolean;
    readonly written?: number | null;
    readonly write30m?: number | null;
    readonly write12h?: number | null;
    readonly reasoning?: number;
    readonly searches?: number;
    readonly images?: number;
    readonly imageTokens?: number;
    readonly imageInput?: number;
    readonly imageSource?: string;
};
type ModelRequest = { readonly model: string; readonly max_output_tokens?: number | undefined };
const weights = new Map<string, readonly [number, number, number]>([
    ["gpt-6.3-astra", [800, 40, 4000]],
    ["gpt-6.2-astra", [800, 40, 4000]],
    ["gpt-6.2-sol", [200, 10, 1000]],
    ["gpt-6.1-sol", [200, 10, 1000]],
    ["gpt-6.1-terra", [100, 5, 500]],
    ["gpt-6-astra", [1000, 100, 5000]],
    ["gpt-6-sol", [200, 20, 1000]],
    ["gpt-6-luna", [10, 1, 50]],
    ["gpt-5.6-luna", [20, 2, 120]],
]);
export function meteredModel(model: string) {
    return weights.has(model);
}
function prices(model: string) {
    const rates = weights.get(model);
    if (!rates) {
        throw failure("model_not_in_plan", 400);
    }
    return rates;
}
function count(n: unknown): n is number {
    return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
export function imageMicroPoints(images: number, input: number) {
    return images * 4000 + input * 800;
}
export function microPoints(model: string, usage: Usage | null | undefined) {
    const [i, c, o] = prices(model);
    if (!usage || usage.inconsistent) {
        return null;
    }
    const { input, output, cached } = usage;
    if (!count(input) || !count(output) || !count(cached) || cached > input) {
        return null;
    }
    if (usage.total != null && usage.total !== input + output) {
        return null;
    }
    const long = input > 272000;
    const images = usage.imageTokens ?? 0,
        imageInput = usage.imageInput ?? 0;
    if (!Number.isSafeInteger(imageInput) || imageInput < 0) {
        return null;
    }
    if (!Number.isSafeInteger(images) || images < 0) {
        return null;
    }
    const textOutput = output - (usage.imageSource === "included" ? images : 0);
    if (textOutput < 0) {
        return null;
    }
    const amount =
        ((input - cached) * i + cached * c) * (long ? 2 : 1) +
        textOutput * o * (long ? 1.5 : 1) +
        imageMicroPoints(images, imageInput);
    return Number.isSafeInteger(amount) ? amount : null;
}

// A conservative admission estimate, never a debit. Do not count base64 characters
// as text tokens. Unknown provider overhead and hosted tools can exceed the estimate.
export function estimateInput(body: object) {
    let pictures = 0;
    const approx = JSON.stringify(body, (key, v) => {
        if (key === "image_url" && typeof v === "string" && v.startsWith("data:image/")) {
            pictures++;
            return "";
        }
        return v;
    });
    const bytes = Buffer.byteLength(approx);
    return { budget: bytes + 1024 + pictures * 4096, tokens: Math.ceil(bytes / 3) + pictures * 4096 };
}
// Reserve 2,000 output tokens for a low-quality square. Only reported usage is settled.
export function budgetFor(body: ModelRequest, images: readonly Readonly<Record<string, unknown>>[], input: number) {
    const low =
        images.length === 1 &&
        images[0]?.["quality"] === "low" &&
        images[0]?.["size"] === "1024x1024" &&
        images[0]?.["model"] === undefined;
    const reserve = images.length ? imageMicroPoints(low ? 2000 : 8000, 0) : 0;
    const [i, , o] = prices(body.model);
    return {
        base: input * i * (input > 272000 ? 2 : 1) + reserve,
        perOutput: o * (input > 272000 ? 1.5 : 1),
        requested: body.max_output_tokens,
    };
}
// One calendar month, China time. Clamp the 29th–31st to the next month's end.
export function nextMonth(ms: number) {
    const offset = 8 * 3600000;
    const date = new Date(ms + offset);
    const day = date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth() + 2, 0);
    date.setUTCDate(Math.min(day, date.getUTCDate()));
    return date.getTime() - offset;
}
