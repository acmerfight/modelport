import { cancellation, type EventData, entry, generationMs } from "../../shared/contracts/api.ts";
import { toolPolicy } from "../../shared/tools.ts";
import type { Actor, Provider, Settings, Store } from "../contracts/ports.ts";
import { requireModel } from "../domain/catalog.ts";
import { Fault, fault } from "../domain/error.ts";
import { access, parse, role } from "./access.ts";
import { confirm, recoverDeliveries } from "./delivery.ts";
import { history } from "./history.ts";
import { members } from "./members.ts";
import { models } from "./models.ts";
import { digest } from "./secrets.ts";
import { sessions } from "./sessions.ts";
import { titles } from "./titles.ts";
export function chatService(store: Store, port: Provider, config: Settings, waitUntil: (task: Promise<void>) => void) {
    const permissions = access(store, config);
    const { limit, secret } = permissions;
    const { catalog, ...preferences } = models(store, port, permissions);
    return {
        ...sessions(store, config, permissions),
        ...members(store, port, config, permissions),
        ...preferences,
        ...titles(store, port, permissions, waitUntil),
        ...history(
            store,
            (owner, signal) => recoverDeliveries(store, port, config.secret, owner, signal),
            (actor, attempt) => {
                // 占用已删除，迟到的结果无法入账。通知网关尽快释放上游连接。
                waitUntil(
                    secret(actor, actor.name)
                        .then((key) => port.cancelDelivery(key, attempt, AbortSignal.timeout(3000)))
                        .catch(() => undefined),
                );
            },
        ),
        async send(a: Actor, body: unknown, stop: AbortSignal, requestId: string | null) {
            role(a, false);
            const unique = crypto.randomUUID();
            const input = {
                ...parse(entry, body),
                unique,
                requestId: parse(cancellation.shape.request_id, requestId ?? unique),
            };
            await limit("chat:" + a.name, 30);
            const saved = await store.turns(a, input.id);
            if (saved.length !== input.revision + (input.replace ? 1 : 0)) {
                throw new Fault(409, "changed");
            }
            // 替换末轮时，原回答只在新回答落库的事务里删除。
            const turns = saved.slice(0, input.revision);
            if (turns.reduce((n, t) => n + t.answer.length + t.question.length, 0) > 180000) {
                throw new Fault(413, "context");
            }
            // 附件只能回到它原来的那一轮。对话在别处改过时，页面里的内容已经对不上。
            const misplaced = input.earlier.some(({ seq, files }) =>
                files.some(({ name, kind }) => !turns[seq]?.files?.some((f) => f.name === name && f.kind === kind)),
            );
            if (misplaced) {
                throw new Fault(409, "changed");
            }
            stop.throwIfAborted();
            const claim = store.claim(a, input);
            const controller = new AbortController();
            const signal = AbortSignal.any([controller.signal, stop]);
            const deadline = setTimeout(() => {
                controller.abort(new Fault(504, "timeout"));
                waitUntil(release());
            }, generationMs);
            let phase: "preparing" | "streaming" | "drawing" | "committing" | "committed" = "preparing";
            let cleanup: Promise<void> | undefined;
            function finish() {
                clearTimeout(deadline);
                stop.removeEventListener("abort", disconnect);
            }
            function release(detach = false) {
                finish();
                controller.abort();
                // 页面断开后由 Worker 拉取图片。显式停止仍由取消接口撤销占用。
                if (phase === "committing" || phase === "committed" || (detach && phase === "drawing")) {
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
                if (
                    !(await store.pending(a, input, {
                        model,
                        files: input.files,
                        mode: input.mode === "auto" && !search && !image ? "chat" : input.mode,
                    }))
                ) {
                    throw new Fault(403, "forbidden");
                }
                signal.throwIfAborted();
                phase = image && input.mode === "image" ? "drawing" : "streaming";
                const send = (image: boolean) =>
                    port.send(key, model, input.files, turns, input.text, signal, {
                        effort: input.reasoning_effort,
                        requestId: input.requestId,
                        attempt: unique,
                        mode: input.mode,
                        search,
                        image,
                        earlier: input.earlier,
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
                let checkAt = 0;
                const close = async (detach = false) => {
                    if (phase !== "committed") {
                        await release(detach);
                    }
                    await source.return({ answer: "", sources: [], references: [], citations: [] });
                };
                return {
                    async next(): Promise<EventData> {
                        try {
                            const item = await source.next();
                            signal.throwIfAborted();
                            if (!item.done) {
                                if (item.value.type === "status" && item.value.value === "drawing") {
                                    phase = "drawing";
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
                                return item.value;
                            }
                            if (!item.value.answer.trim() && !item.value.jpeg) {
                                throw new Fault(502, "interrupted");
                            }
                            // 落库结果不确定时保留原操作，定时任务只拉取已生成的结果。
                            phase = "committing";
                            if (!(await store.saveResult(a.name, await digest(key), unique, item.value))) {
                                throw new Fault(409, "changed");
                            }
                            phase = "committed";
                            finish();
                            await confirm(store, port, key, unique, AbortSignal.timeout(3000)).catch(() =>
                                console.warn("delivery_confirmation_pending"),
                            );
                            return {
                                type: "done",
                                answer: item.value.answer,
                                citations: item.value.citations.length ? item.value.citations : undefined,
                                references: item.value.references.length ? item.value.references : undefined,
                                sources: item.value.sources.length ? item.value.sources : undefined,
                                image: item.value.jpeg ? unique : undefined,
                            };
                        } catch (error) {
                            const failure = signal.aborted
                                ? fault(signal.reason)
                                : error instanceof Fault
                                  ? error
                                  : new Fault(502, "interrupted", error);
                            await close(
                                stop.aborted ||
                                    controller.signal.aborted ||
                                    (phase === "drawing" &&
                                        (error instanceof TypeError || failure.code === "interrupted")),
                            );
                            return {
                                type: "error",
                                code: failure.code,
                            };
                        }
                    },
                    cancel: () => close(true),
                };
            } catch (error) {
                await release(
                    stop.aborted || (phase === "drawing" && error instanceof Fault && error.code === "upstream"),
                );
                throw error;
            }
        },
    };
}
