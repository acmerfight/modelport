import { z } from "zod";

const number = z.number();
const text = z.string();
const error = z.looseObject({ code: text, type: text.optional(), message: text, param: text.nullish() });
const scheduling = z.looseObject({
    limit: number,
    reductions: number,
    waiting: number,
    running: number,
    peakRunning: number,
    peakWaiting: number,
    queued: number,
    rejectedGlobal: number,
    rejectedUser: number,
    timedOut: number,
});
const frame = z.looseObject({
    id: text,
    transport: text,
    outcome: text,
    error: text.optional(),
    stage: text.optional(),
});
const tokens = z.looseObject({ input_tokens: number, output_tokens: number });
const image = z.object({ b64_json: text });
const part = z.object({ type: text, text: text.optional() });
const output = z.array(z.object({ type: text, result: text.nullish(), content: z.array(part).optional() }));
const details = z.looseObject({
    cached_tokens: number.exactOptional(),
    cache_write_tokens: number.exactOptional(),
    cache_write_tokens_details: z
        .object({ ttl_30m_tokens: number.exactOptional(), ttl_12h_tokens: number.exactOptional() })
        .exactOptional(),
});
const usage = z.looseObject({
    input_tokens: number.exactOptional(),
    output_tokens: number.exactOptional(),
    total_tokens: number.exactOptional(),
    input_tokens_details: details.exactOptional(),
    prompt_tokens: number.exactOptional(),
    completion_tokens: number.exactOptional(),
    prompt_tokens_details: details.exactOptional(),
});
const choice = z.object({ message: z.object({ content: text.nullish() }), finish_reason: text.nullish() });
export const replies = {
    failure: z.object({ error }),
    owner: z.object({ plan: text }),
    key: z.object({ key: text }),
    grants: z.tuple([z.object({ id: number, key: text.optional() }), z.object({ id: number, key: text.optional() })]),
    plan: z.looseObject({
        included_points: number,
        used_points: number,
        remaining_points: number,
        max_concurrency: number,
        expires_at: text,
        starts_at: text,
        allowed_models: z.array(text).optional(),
        default_model: text.optional(),
        default_effort: text.optional(),
        pending: number,
        reserved_points: number,
        tokens: z.looseObject({ requests: number }),
        image_generation: z.looseObject({ measured_points: number }),
        web_search: z.looseObject({ count: number }),
    }),
    models: z.object({ data: z.array(z.object({ id: text })), models: z.array(z.object({ slug: text })) }),
    capabilities: z.object({ data: z.array(z.unknown()) }),
    reviews: z.object({ pending_review: number }),
    status: z.object({ scheduling, tokenRate: z.looseObject({ denied: number }) }),
    dashboard: z.object({ history: z.tuple([frame], frame), scheduling, logging: z.looseObject({ dropped: number }) }),
    image: z.object({ data: z.tuple([image], image), usage: tokens, parent_usage: tokens }),
    chat: z.object({
        usage: z.object({
            prompt_tokens: number,
            completion_tokens: number,
            prompt_tokens_details: z.object({ cached_tokens: number }),
        }),
    }),
    generation: z.object({
        id: text.optional(),
        model: text.optional(),
        status: text.optional(),
        output: output.default([]),
        text: text.optional(),
        error: error.nullish(),
        choices: z.array(choice).optional(),
        content: z.array(part).optional(),
        usage: usage.nullish(),
        data: z.array(image).optional(),
    }),
};
