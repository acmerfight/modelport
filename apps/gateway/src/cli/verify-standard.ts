import { randomUUID } from "node:crypto";
import { z } from "zod";
import { GatewayError } from "../contracts/error.ts";

const rejection = z.object({ error: z.object({ code: z.literal("unsupported_service_tier"), param: z.string() }) });
const catalog = z.object({
    models: z.array(
        z.object({
            slug: z.string(),
            additional_speed_tiers: z.array(z.unknown()).max(0).optional(),
            service_tiers: z.array(z.unknown()).max(0).optional(),
            default_service_tier: z.null().optional(),
        }),
    ),
});
const balance = z.object({
    tokens: z.object({ requests: z.literal(0) }),
    used_points: z.literal(0),
    pending: z.literal(0),
    reserved_points: z.literal(0),
});
const standard = z.object({
    status: z.literal("completed"),
    output: z.array(z.unknown()).min(1),
    service_tier: z.enum(["default", "standard"]).nullish(),
});

export async function verifyStandard(base: string, key: string, web: string, model: string, signal: AbortSignal) {
    const send = (path: string, body?: object, attempt?: string) =>
        fetch(base + path, {
            method: body ? "POST" : "GET",
            headers: {
                authorization: "Bearer " + (attempt ? web : key),
                "content-type": "application/json",
                ...(attempt ? { "x-modelport-attempt": attempt, "idempotency-key": attempt } : {}),
            },
            body: body ? JSON.stringify({ model, ...body }) : null,
            signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
            redirect: "error",
        });
    const models = await send("/models");
    const result = catalog.safeParse(await models.json());
    if (!models.ok || !result.success || !result.data.models.some((m) => m.slug === model)) {
        throw new GatewayError("invalid_speed_catalog", "Unexpected service tiers");
    }
    const input = "Reply only with OK.";
    const messages = [{ role: "user", content: input }];
    for (const [path, body] of [
        ["/responses", { input, service_tier: "fast", stream: true }],
        ["/responses/compact", { input, service_tier: "priority" }],
        ["/chat/completions", { messages, service_tier: "ultrafast" }],
        ["/messages", { messages, max_tokens: 64, speed: "fast" }],
        ["/images/generations", { prompt: "Draw one dot.", service_tier: "flex" }],
        ["/internal/delivery", { input, service_tier: "fast", stream: true }],
        ["/responses", { input, service_tier: "unknown" }],
    ] as const) {
        const response = await send(path, body, path === "/internal/delivery" ? randomUUID() : undefined);
        const denied = rejection.safeParse(await response.json());
        if (
            response.status !== 400 ||
            !denied.success ||
            denied.data.error.param !== ("speed" in body ? "speed" : "service_tier") ||
            response.headers.has("x-local-queue-ms") ||
            response.headers.get("x-should-retry") !== "false"
        ) {
            throw new GatewayError("tier_not_blocked", "Expected non-retryable service tier rejection");
        }
    }
    console.log(
        "Verified Standard catalog and seven non-retryable tier rejections across personal and Web credentials",
    );
    const usage = await send("/usage");
    if (!usage.ok || !balance.safeParse(await usage.json()).success) {
        throw new GatewayError("rejected_charge", "A rejected request affected the trial balance");
    }
    console.log("Verified rejected tiers cost zero points with no pending requests or holds");
    const response = await send("/responses", { input, reasoning: { effort: "high" }, service_tier: "auto" });
    const answer = standard.safeParse(await response.json());
    if (!response.ok || !answer.success) {
        throw new GatewayError("standard_failed", "Standard request with high reasoning failed");
    }
    console.log(
        "Verified Standard request with high reasoning, reported tier",
        answer.data.service_tier ?? "unspecified",
    );
}
