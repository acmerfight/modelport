import { z } from "zod";
export const nameSchema = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_-]{3,32}$/);
const password = z.string().min(12).max(128);
const email = z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email())
    .refine((value) => (value.split("@")[0] ?? "").length <= 64);
export const credentials = z.strictObject({
    name: z.union([email, z.literal("admin")]),
    password,
    newPassword: password.optional(),
});
export const passwordChange = z.strictObject({ password, newPassword: password });
export const enrollment = z
    .strictObject({
        email,
        verified: z.literal(true),
        api: z.boolean(),
        points: z.int().positive().max(1000000).optional(),
        link: z.boolean().optional(),
    })
    .refine((v) => !v.link || (!v.api && v.points === undefined));
export const edit = z.union([
    z.strictObject({ reset: z.literal(true) }),
    z.strictObject({ api: z.enum(["issue", "rotate", "revoke"]) }),
    z.strictObject({ active: z.boolean() }),
]);
export const keyStatus = z.strictObject({ api: z.boolean() });
export const grant = z.strictObject({
    id: z.int().positive(),
    api: z.boolean(),
    key: z
        .string()
        .regex(/^sk-month-[a-f0-9]{64}$/)
        .optional(),
});
export const delivery = z.strictObject({
    email: email.optional(),
    password: password.optional(),
    key: grant.shape.key,
    base: z.url().optional(),
    api: z.boolean().optional(),
});
export const account = z.object({ name: nameSchema, admin: z.boolean(), email: email.nullable().optional() });
export const members = z.array(
    z.object({
        name: nameSchema,
        email: email.nullable(),
        active: z.boolean(),
        pending: z.boolean().default(false),
        retries: z.int().nonnegative().nullable().default(null),
        created: z.number(),
    }),
);
export const usage = z.object({
    status: z.enum(["active", "expired", "exhausted"]),
    included_points: z.number().nonnegative(),
    used_points: z.number().nonnegative(),
    remaining_points: z.number().nonnegative(),
    reserved_points: z.number().nonnegative(),
    available_points: z.number().nonnegative().optional(),
    pending_review: z.int().nonnegative().optional(),
    expires_at: z.iso.datetime(),
    default_model: z.string().optional(),
    default_effort: z.string().optional(),
    allowed_models: z.array(z.string()).optional(),
});
const modelId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/);
export const models = z.array(modelId).max(128);
export const effort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);
export type Effort = z.infer<typeof effort>;
export const preference = z.strictObject({ model: modelId, reasoning_effort: effort.nullable().optional() });
export type Preference = z.infer<typeof preference>;
export const preferences = z.object({ model: modelId.optional(), efforts: z.record(modelId, effort).optional() });
export type Preferences = z.infer<typeof preferences>;
export const hostedTool = z.enum(["web_search", "image_generation"]);
export const mode = z.enum(["auto", "search", "image", "chat"]);
export type Mode = z.infer<typeof mode>;
export const modelDetails = z
    .array(
        z.object({
            id: modelId,
            hosted_tools: z.array(hostedTool).optional(),
            reasoning_efforts: z.array(effort).max(32),
            default_effort: effort.nullable(),
            selected: z.literal(true).optional(),
            preferred_effort: effort.optional(),
        }),
    )
    .max(128);
export type ModelDetails = z.infer<typeof modelDetails>[number];
export const catalogResponse = modelDetails.or(
    models.transform((ids) =>
        ids.map((id) => ({
            id,
            reasoning_efforts: [],
            default_effort: null,
        })),
    ),
);
const label = z.strictObject({
    name: z
        .string()
        .trim()
        .min(1)
        .max(150)
        .refine((n) => !/[\\/\p{Cc}\p{Cf}]/u.test(n)),
    kind: z.enum(["document", "image", "audio", "video"]),
});
const jpeg = z
    .string()
    .max(2500000)
    .startsWith("data:image/jpeg;base64,")
    .refine((v) => {
        try {
            const b = atob(v.slice(23));
            return b.startsWith("\xff\xd8\xff") && b.endsWith("\xff\xd9");
        } catch {
            return false;
        }
    });
export const attachments = z
    .array(
        label.extend({ text: z.string().trim().max(48000), images: z.array(jpeg).max(8) }).refine((f) => {
            switch (f.kind) {
                case "image":
                    return !f.text && f.images.length === 1;
                case "video":
                    return f.images.length > 0;
                case "audio":
                    return Boolean(f.text) && !f.images.length;
                case "document":
                    return Boolean(f.text || f.images.length);
            }
        }),
    )
    .max(4)
    .refine(
        (list) =>
            list.flatMap((f) => f.images).length <= 10 &&
            list.reduce((n, f) => n + f.text.length, 0) <= 48000 &&
            JSON.stringify(list).length <= 5200000,
    );
export type Attachment = z.infer<typeof attachments>[number];
export const labels = z.array(label).max(4);
export const messageLimit = 12000;
export const cancellation = z.strictObject({
    id: z.uuid(),
    revision: z.int().min(0).max(99),
    request_id: z.uuid(),
});
export const entry = cancellation.omit({ request_id: true }).extend({
    files: attachments.default([]),
    mode: mode.default("chat"),
    model: modelId.optional(),
    reasoning_effort: effort.optional(),
    text: z.string().trim().min(1).max(messageLimit),
});
export const threads = z.array(z.object({ id: z.uuid(), title: z.string(), updated: z.number() }));
export const citation = z.object({
    url: z
        .string()
        .max(2048)
        .refine((value) => {
            if (!URL.canParse(value) || /[\p{Cc}\p{Cf}]/u.test(value)) {
                return false;
            }
            const url = new URL(value);
            return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
        }),
    title: z.string().max(240),
});
export const sources = z.array(citation).max(16);
export type Source = z.infer<typeof citation>;
const output = z.object({ sources: sources.optional(), image: z.uuid().optional() });
export const history = z.array(
    output.extend({
        seq: z.int(),
        model: modelId.nullish(),
        files: labels.optional(),
        question: z.string(),
        answer: z.string(),
    }),
);
export const event = z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), value: z.string() }),
    z.object({ type: z.literal("status"), value: z.enum(["searching", "drawing"]) }),
    output.extend({ type: z.literal("done") }),
    z.object({ type: z.literal("error"), code: z.string() }),
]);
export type Account = z.infer<typeof account>;
export type Usage = z.infer<typeof usage>;
export type Edit = z.infer<typeof edit>;
export type Turn = z.infer<typeof history>[number];
export type EventData = z.infer<typeof event>;
