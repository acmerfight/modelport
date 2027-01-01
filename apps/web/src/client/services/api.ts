import { z } from "zod";
import { event, type Mode, responseMs } from "../../shared/contracts/api.ts";
import { type FailureCode, failureCode } from "../../shared/contracts/errors.ts";
import { errors, zh } from "../../shared/locale/zh.ts";

class Problem extends Error {
    readonly code: FailureCode;
    constructor(code: FailureCode, cause?: unknown) {
        super(code, { cause });
        this.code = code;
    }
}
export function unconfirmed(e: unknown) {
    return (
        !(e instanceof Problem) ||
        hasCode(e, "unavailable") ||
        hasCode(e, "timeout") ||
        hasCode(e, "management_unconfirmed")
    );
}
export function hasCode(error: unknown, code: FailureCode) {
    return error instanceof Problem && error.code === code;
}
export function notice(e: unknown, mode?: Mode) {
    if (mode === "image" && hasCode(e, "request_exceeds_balance")) {
        return zh.imageBalance;
    }
    return e instanceof Problem ? (errors[e.code] ?? zh.failure) : zh.failure;
}
export async function request(
    name: string,
    path: string,
    body: object | undefined,
    signal: AbortSignal,
    options: { readonly remove?: boolean; readonly keepalive?: boolean; readonly requestId?: string } = {},
) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.requestId ? responseMs : 30000)]);
    const res = await fetch("/api" + path, {
        method: options.remove ? "DELETE" : body ? "POST" : "GET",
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        keepalive: options.keepalive ?? path === "/preferences",
        headers: {
            ...(options.requestId ? { "X-Request-ID": options.requestId } : {}),
            "X-Chat": "1",
            "X-Account": name,
            "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : null,
        // 流式请求给服务端十分钟截止时间留出收尾余量。
        signal: deadline,
    }).catch((error: unknown) => {
        signal.throwIfAborted();
        throw new Problem(options.requestId ? "interrupted" : deadline.aborted ? "timeout" : "unavailable", error);
    });
    signal.throwIfAborted();
    if (!res.ok) {
        const raw = z.object({ error: failureCode }).safeParse(await res.json().catch(() => null));
        const code = raw.success ? raw.data.error : "unavailable";
        signal.throwIfAborted();
        if (name && (res.status === 401 || code === "account_changed")) {
            window.dispatchEvent(new Event("session-ended"));
        }
        throw new Problem(code);
    }
    return res;
}
export function online() {
    return navigator.onLine;
}
export async function read<T>(name: string, path: string, schema: z.ZodType<T>, signal: AbortSignal, body?: object) {
    const res = await request(name, path, body, signal);
    try {
        const value = schema.parse(await res.json());
        signal.throwIfAborted();
        return value;
    } catch (error) {
        signal.throwIfAborted();
        throw new Problem(
            error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "unavailable",
            error,
        );
    }
}
export async function receive(
    name: string,
    requestId: string,
    body: object,
    signal: AbortSignal,
    append: (v: string) => void,
    progress: (value: "searching" | "drawing") => void,
) {
    // 响应头返回前断网也可能已经完成生成，不能按普通请求失败提示重发。
    const response = await request(name, "/chats", body, signal, { requestId }).catch((error: unknown) => {
        signal.throwIfAborted();
        throw error instanceof Problem ? error : new Problem("interrupted", error);
    });
    if (!response.body) {
        throw new Problem("interrupted");
    }
    const reader = response.body.pipeThrough(new TextDecoderStream(), { signal }).getReader();
    let pending = "";
    try {
        for (;;) {
            const item = await reader.read();
            if (item.done) {
                throw new Problem("interrupted");
            }
            const frames = (pending + item.value).split("\n\n");
            pending = frames.pop() ?? "";
            for (const frame of frames) {
                if (!frame.startsWith("data: ")) {
                    throw new Problem("interrupted");
                }
                const data = event.parse(JSON.parse(frame.slice(6)));
                if (data.type === "done") {
                    return {
                        answer: data.answer,
                        image: data.image,
                        sources: data.sources,
                        references: data.references,
                        citations: data.citations,
                    };
                }
                if (data.type === "error") {
                    throw new Problem(data.code);
                }
                if (data.type === "status") {
                    progress(data.value);
                } else {
                    append(data.value);
                }
            }
        }
    } catch (error) {
        signal.throwIfAborted();
        throw error instanceof Problem ? error : new Problem("interrupted", error);
    } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}
