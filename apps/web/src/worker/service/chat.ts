import { imageScope } from "@modelport/contracts";
import { z } from "zod";
import { cancellation, type EventData, entry, generationMs } from "../../shared/contracts/api.ts";
import { toolPolicy } from "../../shared/tools.ts";
import type { Actor, Provider, Settings, Store } from "../contracts/ports.ts";
import { requireModel } from "../domain/catalog.ts";
import { Fault, fault } from "../domain/error.ts";
import { finalOutput } from "../domain/output.ts";
import { access, parse, role } from "./access.ts";
import { history } from "./history.ts";
import { members } from "./members.ts";
import { models } from "./models.ts";
import { verifyProof } from "./secrets.ts";
import { sessions } from "./sessions.ts";
export function chatService(store: Store, port: Provider, config: Settings, waitUntil: (task: Promise<void>) => void) {
    const permissions = access(store, config);
    const { limit, secret } = permissions;
    const { catalog, ...preferences } = models(store, port, permissions);
    return {
        ...sessions(store, config, permissions),
        ...members(store, port, config, permissions),
        ...preferences,
        ...history(store, (actor, attempt) => {
            // 占用已删除，迟到的图片无法入账。通知网关尽快释放上游连接。
            waitUntil(
                secret(actor, actor.name)
                    .then((key) => port.stopDrawing(key, attempt, AbortSignal.timeout(3000)))
                    .catch(() => undefined),
            );
        }),
        async saveImage(header: string | null, body: unknown) {
            if (!(await verifyProof(config.management, header, imageScope(JSON.stringify(body))))) {
                throw new Fault(401, "forbidden");
            }
            const { id, digest, attempt, output } = parse(
                z.strictObject({
                    id: z.int().positive(),
                    digest: z.base64().length(44),
                    attempt: z.uuid(),
                    output: z.array(z.unknown()),
                }),
                body,
            );
            const { text, result } = finalOutput({ status: "completed", output }, "image", true, true);
            if (text.length > 200000 || !(await store.saveImage("m-" + id, digest, attempt, text, result))) {
                throw new Fault(403, "forbidden");
            }
        },
        async send(a: Actor, body: unknown, stop: AbortSignal, requestId: string | null) {
            role(a, false);
            const unique = crypto.randomUUID();
            const input = {
                ...parse(entry, body),
                unique,
                requestId: parse(cancellation.shape.request_id, requestId ?? unique),
            };
            await limit("chat:" + a.name, 30);
            const turns = await store.turns(a, input.id);
            if (turns.length !== input.revision) {
                throw new Fault(409, "changed");
            }
            if (turns.reduce((n, t) => n + t.answer.length + t.question.length, 0) > 180000) {
                throw new Fault(413, "context");
            }
            stop.throwIfAborted();
            const claim = store.claim(a, input);
            const controller = new AbortController();
            const signal = AbortSignal.any([controller.signal, stop]);
            const deadline = setTimeout(() => {
                controller.abort(new Fault(504, "timeout"));
                waitUntil(release());
            }, generationMs);
            let drawing = false;
            let cleanup: Promise<void> | undefined;
            function finish() {
                clearTimeout(deadline);
                stop.removeEventListener("abort", disconnect);
            }
            function release(detach = false) {
                finish();
                controller.abort();
                // 页面断开后由网关交付图片。显式停止仍由取消接口撤销占用。
                if (detach && drawing) {
                    return Promise.resolve();
                }
                cleanup ??= claim.then((claimed) => (claimed ? store.release(input) : undefined));
                return cleanup;
            }
            // 首字返回前还没有响应流，断开时也要等本次占用释放。
            function disconnect() {
                waitUntil(release(true));
            }
            stop.addEventListener("abort", disconnect, { once: true });
            try {
                if (!(await claim)) {
                    throw new Fault(409, "changed");
                }
                signal.throwIfAborted();
                const key = await secret(a, a.name);
                const { info, choices } = await catalog(key, signal, true);
                if (info.status !== "active") {
                    throw info.status === "expired" ? new Fault(403, "plan") : new Fault(402, "quota");
                }
                const choice = requireModel(choices, input.model, input.reasoning_effort);
                const model = choice.id;
                const {
                    autoTools: auto,
                    useSearch: search,
                    useImage: image,
                    unavailable,
                } = toolPolicy(
                    choice.hosted_tools,
                    input.mode,
                    input.files.length > 0 || turns.some((t) => t.files?.length),
                );
                if (unavailable) {
                    throw new Fault(400, "tool_unavailable");
                }
                if (!(await store.pending(a, input, image ? { model, files: input.files } : undefined))) {
                    throw new Fault(403, "forbidden");
                }
                signal.throwIfAborted();
                drawing = image && input.mode === "image";
                const send = (image: boolean) =>
                    port.send(key, model, input.files, turns, input.text, signal, {
                        effort: input.reasoning_effort,
                        requestId: input.requestId,
                        attempt: unique,
                        mode: input.mode,
                        search,
                        image,
                    });
                // 仅当网关明确在预留阶段拒绝时，去掉可选生图。沿用幂等键，绝不重放已开始的生成。
                const source = await send(image).catch(async (error: unknown) => {
                    if (
                        !(
                            auto &&
                            image &&
                            error instanceof Fault &&
                            error.status === 402 &&
                            error.code === "request_exceeds_balance"
                        )
                    ) {
                        throw error;
                    }
                    if (!(await store.pending(a, input))) {
                        throw new Fault(403, "forbidden");
                    }
                    signal.throwIfAborted();
                    return send(false);
                });
                let answer = "";
                let sealed = false;
                let checkAt = 0;
                const close = async (detach = false) => {
                    if (!sealed) {
                        await release(detach);
                    }
                    await source.return({ sources: [] });
                };
                return {
                    async next(): Promise<EventData> {
                        try {
                            const item = await source.next();
                            signal.throwIfAborted();
                            if (!item.done) {
                                if (item.value.type === "status" && item.value.value === "drawing") {
                                    drawing = true;
                                }
                                // 首段和长回答途中复核会话，避免每个分片都访问 D1。
                                if (Date.now() >= checkAt) {
                                    if (!(await store.pending(a, input))) {
                                        throw new Fault(403, "forbidden");
                                    }
                                    signal.throwIfAborted();
                                    checkAt = Date.now() + 2000;
                                }
                                if (item.value.type === "status") {
                                    return item.value;
                                }
                                answer += item.value.value;
                                if (answer.length > 200000) {
                                    throw new Fault(502, "incomplete");
                                }
                                return item.value;
                            }
                            if (!answer.trim() && !item.value.jpeg) {
                                throw new Fault(502, "interrupted");
                            }
                            if (!(await store.commit(a, input, answer, model, input.files, item.value))) {
                                throw new Fault(409, "changed");
                            }
                            sealed = true;
                            finish();
                            return {
                                type: "done",
                                sources: item.value.sources.length ? item.value.sources : undefined,
                                image: item.value.jpeg ? unique : undefined,
                            };
                        } catch (error) {
                            const failure = signal.aborted
                                ? fault(signal.reason)
                                : error instanceof Fault
                                  ? error
                                  : new Fault(502, "interrupted", error);
                            await close(stop.aborted || controller.signal.aborted);
                            return {
                                type: "error",
                                code: failure.code,
                            };
                        }
                    },
                    cancel: () => close(true),
                };
            } catch (error) {
                await release(stop.aborted);
                throw error;
            }
        },
    };
}
