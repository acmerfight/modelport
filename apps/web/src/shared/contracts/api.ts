import { z } from "zod";
import { failureCode } from "./errors.ts";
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
const keyVersion = z.int().nonnegative();
export const edit = z.union([
    z.strictObject({ reset: z.literal(true) }),
    z.strictObject({ api: z.enum(["issue", "rotate", "revoke"]), keyVersion: keyVersion.optional() }),
    z.strictObject({ active: z.boolean() }),
]);
export const keyStatus = z.strictObject({ api: z.boolean(), keyVersion });
export type KeyStatus = Readonly<z.infer<typeof keyStatus>>;
export const grant = z.strictObject({
    id: z.int().positive(),
    api: z.boolean(),
    keyVersion: keyVersion.optional(),
    key: z
        .string()
        .regex(/^sk-month-[a-f0-9]{64}$/)
        .optional(),
});
const apiDelivery = z.discriminatedUnion("api", [
    z.strictObject({ api: z.literal(true), base: z.url(), key: grant.shape.key }),
    z.strictObject({ api: z.literal(false), base: z.url() }),
]);
export const delivery = z.union([
    z.strictObject({ password }),
    apiDelivery,
    z.strictObject({ password, email, api: z.literal(true), base: z.url(), key: grant.shape.key }),
    z.strictObject({ password, email, api: z.literal(false), base: z.url() }),
]);
export const account = z.discriminatedUnion("admin", [
    z.object({ admin: z.literal(true), name: z.literal("admin"), email: z.null() }),
    z.object({ admin: z.literal(false), name: nameSchema.refine((name) => name !== "admin"), email }),
]);
const identity = z.object({ name: nameSchema, email, created: z.number() });
export const members = z.array(
    z.discriminatedUnion("access", [
        identity.extend({ access: z.enum(["active", "disabled", "enabling"]) }),
        identity.extend({ access: z.literal("disabling"), retries: z.int().nonnegative() }),
    ]),
);
type Value<T> = T extends object ? { readonly [K in keyof T]: Value<T[K]> } : T;
export type Member = Value<z.infer<typeof members>[number]>;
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
export const effort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
export type Effort = Value<z.infer<typeof effort>>;
export const preference = z.strictObject({
    model: modelId,
    reasoning_effort: effort.nullable().optional(),
    order: z.strictObject({ writer: z.uuid(), sequence: z.int().positive() }).optional(),
});
export type Preference = Value<z.infer<typeof preference>>;
// 旧偏好逐项校验，已下线的档位回到默认值，其他模型的选择仍有效。
export const preferences = z.object({
    model: modelId.optional(),
    efforts: z.record(modelId, effort.optional().catch(undefined)).optional(),
});
export type Preferences = Value<z.infer<typeof preferences>>;
export const hostedTool = z.enum(["web_search", "image_generation"]);
export const mode = z.enum(["auto", "search", "image", "chat"]);
export type Mode = Value<z.infer<typeof mode>>;
export function offeredEffort(levels: readonly Effort[], value: string | null | undefined) {
    return levels.find((level) => level === value);
}
export const modelDetails = z
    .array(
        z.object({
            id: modelId,
            hosted_tools: z.array(hostedTool).optional(),
            // 网关没有说明时留空，不能当作看不了图片。
            images: z.boolean().optional(),
            reasoning_efforts: z.array(effort).max(32),
            default_effort: effort.nullable(),
            preferred_effort: effort.optional(),
        }),
    )
    .max(128);
export type ModelDetails = Value<z.infer<typeof modelDetails>[number]>;
export const catalogResult = z
    .strictObject({ selected: modelId.nullable(), items: modelDetails })
    .refine(({ items, selected }) => {
        const ids = new Set(items.map((m) => m.id));
        return (
            ids.size === items.length &&
            (selected === null || ids.has(selected)) &&
            items.every(
                ({ reasoning_efforts: levels, default_effort, preferred_effort }) =>
                    new Set(levels).size === levels.length &&
                    (!default_effort || offeredEffort(levels, default_effort)) &&
                    (!preferred_effort || offeredEffort(levels, preferred_effort)),
            )
        );
    });
export type Catalog = Value<z.infer<typeof catalogResult>>;
export function modelGrant(
    choices: readonly ModelDetails[],
    model: string | undefined,
    level: Effort | null | undefined,
) {
    const choice = model === undefined ? choices[0] : choices.find((item) => item.id === model);
    if (!choice) {
        return { kind: "model" } as const;
    }
    if (level && !offeredEffort(choice.reasoning_efforts, level)) {
        return { kind: "effort" } as const;
    }
    return { kind: "granted", choice } as const;
}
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
export const attachmentLimit = 4;
export const turnLimit = 100;
export const generationMs = 600000;
const cleanupMs = 30000;
export const responseMs = generationMs + cleanupMs;
export const claimMs = responseMs + cleanupMs;
// 一次请求能带的附件总量，本轮和沿用的附件合并计算。
export const attachmentBudget = { images: 10, text: 48000, size: 5200000 } as const;
function affordable(files: readonly { readonly text: string; readonly images: readonly string[] }[]) {
    return (
        files.reduce((n, f) => n + f.images.length, 0) <= attachmentBudget.images &&
        files.reduce((n, f) => n + f.text.length, 0) <= attachmentBudget.text &&
        JSON.stringify(files).length <= attachmentBudget.size
    );
}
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
    .max(attachmentLimit)
    .refine(affordable);
export type Attachment = Value<z.infer<typeof attachments>[number]>;
export const labels = z.array(label).max(attachmentLimit);
export const messageLimit = 12000;
export const cancellation = z.strictObject({
    id: z.uuid(),
    revision: z
        .int()
        .min(0)
        .max(turnLimit - 1),
    request_id: z.uuid(),
});
export const answerLimit = 200000;
// 停止时附上页面已显示的正文。旧页面不带正文，仍只撤销生成。
export const stopping = cancellation.extend({ answer: z.string().max(answerLimit).optional() });
export const stopped = z.object({ kept: z.boolean() });
const earlierFiles = z.array(z.strictObject({ seq: cancellation.shape.revision, files: attachments }));
export type EarlierFiles = Value<z.infer<typeof earlierFiles>>;
export const entry = cancellation
    .omit({ request_id: true })
    .extend({
        replace: z.boolean().default(false),
        files: attachments.default([]),
        // 页面里还留着的前几轮附件。只随本次请求转发，不写入历史。
        earlier: earlierFiles
            .max(turnLimit)
            .refine((list) => new Set(list.map(({ seq }) => seq)).size === list.length)
            .default([]),
        mode: mode.default("chat"),
        model: modelId.optional(),
        reasoning_effort: effort.optional(),
        text: z.string().trim().min(1).max(messageLimit),
    })
    .refine(({ files, earlier }) => affordable([...files, ...earlier.flatMap((turn) => turn.files)]));
export const titleLimit = 52;
// 空标题恢复为自动标题。
export const rename = z.strictObject({
    title: z
        .string()
        .trim()
        .max(titleLimit)
        .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value)),
});
export const suggestedTitle = z.object({ title: z.string().nullable() });
export const threads = z.array(
    z.object({ id: z.uuid(), title: z.string(), updated: z.number(), pending: z.boolean().optional() }),
);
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
export const sourceGroupLimit = 16;
export const citationLimit = 256;
const sources = z.array(citation).max(sourceGroupLimit);
export type Source = Value<z.infer<typeof citation>>;
const anchor = z.strictObject({
    start: z.int().nonnegative(),
    end: z.int().nonnegative(),
    source: z
        .int()
        .min(0)
        .max(sourceGroupLimit - 1),
});
export type Citation = Value<z.infer<typeof anchor>>;
export const citations = z.array(anchor).max(citationLimit);
const output = z.object({
    answer: z.string().max(answerLimit),
    sources: sources.optional(),
    references: sources.optional(),
    citations: citations.optional(),
    image: z.uuid().optional(),
});
export const history = z.array(
    output.extend({
        seq: z.int(),
        model: modelId.nullish(),
        files: labels.optional(),
        question: z.string(),
        stopped: z.boolean().optional(),
    }),
);
export const event = z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), value: z.string() }),
    z.object({ type: z.literal("status"), value: z.enum(["searching", "drawing"]) }),
    output.extend({ type: z.literal("done") }),
    z.object({ type: z.literal("error"), code: failureCode }),
]);
export type Account = Value<z.infer<typeof account>>;
export type Usage = Value<z.infer<typeof usage>>;
export type Edit = Value<z.infer<typeof edit>>;
export type Turn = Value<z.infer<typeof history>[number]>;
export type EventData = Value<z.infer<typeof event>>;
