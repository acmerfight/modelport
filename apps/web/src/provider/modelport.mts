import { managementPath } from "@modelport/contracts";
import { z } from "zod";
import { effort, grant, modelDetails, models, usage } from "../contracts/api.mts";
import type { Provider } from "../contracts/ports.mts";
import { Fault } from "../domain/error.mts";

const chunk = z.object({
    choices: z.array(
        z.object({
            delta: z.object({ content: z.string().nullish(), refusal: z.string().nullish() }),
            finish_reason: z.string().nullish(),
        }),
    ),
});
async function* stream(response: Response) {
    if (!response.body) {
        throw new Fault(502, "interrupted");
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "",
        finished = false;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) {
                throw new Fault(502, "interrupted");
            }
            pending += value;
            if (pending.length > 1000000) {
                throw new Fault(502, "interrupted");
            }
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines) {
                if (!line.startsWith("data:")) {
                    continue;
                }
                const raw = line.slice(5).trim();
                if (raw === "[DONE]") {
                    if (!finished) {
                        throw new Fault(502, "interrupted");
                    }
                    return;
                }
                const first = chunk.parse(JSON.parse(raw)).choices[0];
                if (!first) {
                    continue;
                }
                const text = first.delta.content ?? first.delta.refusal;
                if (text) {
                    yield text;
                }
                if (first.finish_reason) {
                    if (first.finish_reason !== "stop") {
                        throw new Fault(502, "incomplete");
                    }
                    finished = true;
                }
            }
        }
    } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}
export function modelPort(base: string, request: (r: Request) => Promise<Response>, managementKey?: string): Provider {
    const url = new URL(base);
    if (
        (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !/^\/v1\/?$/.test(url.pathname)
    ) {
        throw new Fault(503, "configuration");
    }
    async function call(key: string, signal: AbortSignal, body?: object, resource = "usage") {
        let response: Response;
        try {
            response = await request(
                new Request(url.origin + "/v1/" + (body ? "chat/completions" : resource), {
                    method: body ? "POST" : "GET",
                    headers: {
                        Authorization: "Bearer " + key,
                        "Content-Type": "application/json",
                        Accept: body ? "text/event-stream" : "application/json",
                    },
                    body: body ? JSON.stringify(body) : null,
                    redirect: "manual",
                    signal,
                }),
            );
        } catch (error) {
            throw new Fault(502, "upstream", error);
        }
        if (response.ok) {
            return response;
        }
        if (response.status === 402 || response.status === 429) {
            const tooLarge = response.status === 402;
            const expected = tooLarge ? "request_exceeds_balance" : "quota_reserved";
            const result = z
                .object({ error: z.object({ code: z.literal(expected) }) })
                .safeParse(await response.json().catch(() => null));
            throw new Fault(response.status, result.success ? expected : tooLarge ? "quota" : "busy");
        }
        await response.body?.cancel();
        if (response.status === 413) {
            throw new Fault(413, "too_large");
        }
        if (response.status === 400) {
            throw new Fault(400, "unsupported");
        }
        if ([401, 403].includes(response.status)) {
            throw new Fault(403, "plan");
        }
        throw new Fault(502, "upstream");
    }
    async function lookup<T>(key: string, signal: AbortSignal, resource: string, decode: (data: unknown) => T) {
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), 15000);
        try {
            const res = await call(key, AbortSignal.any([signal, timeout.signal]), undefined, resource);
            try {
                return decode(await res.json());
            } catch (error) {
                throw new Fault(502, "upstream", error);
            }
        } finally {
            clearTimeout(timer);
        }
    }
    return {
        base: url.origin + "/v1",
        async manage(command, signal) {
            if (!managementKey || !/^mp-admin-[a-f0-9]{64}$/.test(managementKey)) {
                throw new Fault(503, "management_setup");
            }
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 15000);
            const deadline = AbortSignal.any([signal, controller.signal]);
            const send = async () => {
                const r = await request(
                    new Request(url.origin + managementPath, {
                        method: "POST",
                        redirect: "manual",
                        headers: { Authorization: "Bearer " + managementKey, "Content-Type": "application/json" },
                        body: JSON.stringify(command),
                        signal: deadline,
                    }),
                );
                if (!r.ok) {
                    await r.body?.cancel();
                    if ([502, 503, 504].includes(r.status)) {
                        throw new Error("management_unavailable");
                    }
                    if ([401, 403, 404].includes(r.status)) {
                        throw new Fault(503, "management_setup");
                    }
                    if (r.status === 409) {
                        throw new Fault(409, command.action === "issue" ? "key_changed" : "bound");
                    }
                    throw new Fault(502, "management");
                }
                return grant.parse(await r.json());
            };
            try {
                // 仅版本化停用允许在同一截止时间内重试一次，不能重放发钥或生成请求。
                return await send().catch((error: unknown) => {
                    if (command.action !== "disable" || deadline.aborted || error instanceof Fault) {
                        throw error;
                    }
                    return send();
                });
            } catch (error) {
                if (error instanceof Fault) {
                    throw error;
                }
                throw new Fault(502, "management", error);
            } finally {
                clearTimeout(timer);
            }
        },
        async usage(key, signal) {
            return usage.parse(
                await lookup(key, signal, "usage", (raw) => usage.extend({ plan: z.literal("monthly") }).parse(raw)),
            );
        },
        async models(key, signal) {
            return models.parse(
                await lookup(key, signal, "models", (raw) =>
                    z
                        .object({ data: z.array(z.object({ id: z.string() })) })
                        .parse(raw)
                        .data.map((row) => row.id),
                ),
            );
        },
        async capabilities(key, signal) {
            try {
                const raw = await lookup(
                    key,
                    signal,
                    "capabilities",
                    (body) =>
                        z
                            .object({
                                data: z
                                    .array(
                                        z.object({
                                            id: z.string(),
                                            reasoning_efforts: z.array(z.string()).max(32),
                                            default_effort: z.string().nullish(),
                                        }),
                                    )
                                    .max(128),
                            })
                            .parse(body).data,
                );
                return modelDetails.parse(
                    raw.map((item) => ({
                        id: item.id,
                        reasoning_efforts: item.reasoning_efforts.filter((level) => effort.safeParse(level).success),
                        default_effort: effort.safeParse(item.default_effort).data ?? null,
                    })),
                );
            } catch (error) {
                signal.throwIfAborted();
                if (error instanceof Fault && error.message === "plan") {
                    throw error;
                }
                // 旧网关可能未提供能力接口，仍允许使用原有的默认档位。
                return [];
            }
        },
        async send(key, model, files, turns, question, signal, reasoning_effort) {
            const past = turns.flatMap((t) => [
                { role: "user", content: t.question },
                { role: "assistant", content: t.answer },
            ]);
            const parts = files.flatMap((f) => [
                { type: "text", text: JSON.stringify({ attachment: f.name, type: f.kind, content: f.text }) },
                ...f.images.map((url) => ({ type: "image_url", image_url: { url, detail: "auto" } })),
            ]);
            const messages = [
                ...past,
                { role: "user", content: files.length ? [...parts, { type: "text", text: question }] : question },
            ];
            const res = await call(key, signal, { model, messages, stream: true, reasoning_effort });
            if (!res.headers.get("content-type")?.includes("text/event-stream")) {
                await res.body?.cancel();
                throw new Fault(502, "upstream");
            }
            return stream(res);
        },
    };
}
