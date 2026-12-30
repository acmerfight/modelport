import type { Item, ResponseData } from "../contracts/wire.ts";
import type { Usage } from "./pricing.ts";

// Input is the provider's output only, never a caller's replayed history.
export function generated(items: readonly Item[]) {
    const ids = new Set<string>();
    return items.filter((x) => {
        if (
            x?.type !== "image_generation_call" ||
            typeof x.result !== "string" ||
            !x.result ||
            (x.status && x.status !== "completed")
        ) {
            return false;
        }
        if (x.id && ids.has(x.id)) {
            return false;
        }
        if (x.id) {
            ids.add(x.id);
        }
        return true;
    });
}

// Tool usage is separate from Responses usage. Counts explicitly included in
// the parent output must be subtracted there before applying the image rate.
export function meterTools(response: ResponseData, parent: Usage | null) {
    // A completed lookup can use zero external requests. Keep the completed
    // activity visible in usage without adding a per-search charge.
    const requests = response.tool_usage?.web_search?.num_requests;
    const searches =
        typeof requests === "number" && Number.isSafeInteger(requests) && requests > 0
            ? requests
            : response.output.filter((item) => item.type === "web_search_call" && item.status === "completed").length;
    const usage = parent && searches ? { ...parent, searches } : parent;
    const images = generated(response.output);
    if (!images.length) {
        return usage;
    }
    const included = response.usage?.output_tokens_details?.image_tokens ?? 0;
    const tool = response.tool_usage?.image_gen ?? response.tool_usage?.image_generation;
    const count = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
    const pending = { ...usage, images: images.length, inconsistent: true };
    if (!count(included) || included > (usage?.output ?? 0)) {
        return pending;
    }
    let imageInput = 0,
        imageTokens = 0;
    if (tool) {
        const { input_tokens: i, output_tokens: o, total_tokens: t } = tool;
        if (!count(i) || !count(o) || !o || (t != null && t !== i + o)) {
            return pending;
        }
        imageInput = i;
        imageTokens = o;
    } else if (included) {
        imageTokens = included;
    } else if (
        images.every((x) => count(x.usage?.input_tokens) && count(x.usage?.output_tokens) && x.usage.output_tokens > 0)
    ) {
        for (const x of images) {
            imageInput += x.usage?.input_tokens ?? 0;
            imageTokens += x.usage?.output_tokens ?? 0;
        }
    } else {
        return pending;
    }
    if (included && included !== imageTokens) {
        return pending;
    }
    return {
        ...usage,
        images: images.length,
        imageInput,
        imageTokens,
        imageSource: included ? "included" : "reported",
    };
}
