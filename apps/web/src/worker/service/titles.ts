import { z } from "zod";
import type { Actor, Provider, Store } from "../contracts/ports.ts";
import { fault } from "../domain/error.ts";
import { readTitle, selfTitled, titleText } from "../domain/title.ts";
import { type Access, parse, role } from "./access.ts";
import { confirm } from "./delivery.ts";
import { digest } from "./secrets.ts";

export function titles(
    store: Store,
    port: Provider,
    { limit, secret }: Access,
    waitUntil: (task: Promise<void>) => void,
) {
    async function generate(a: Actor, chat: string) {
        const topic = await store.topic(a, chat);
        if (!topic || selfTitled(topic)) {
            return null;
        }
        const key = await secret(a, a.name);
        const attempt = crypto.randomUUID();
        const signal = AbortSignal.timeout(20000);
        let discard = true;
        try {
            // 同一问题的幂等键固定。多个页面同时请求或重新生成回答，都只生成并扣费一次。
            const operation = "title:" + (await digest(chat + "\n" + topic.question));
            const title = readTitle(await port.title(key, titleText(topic), signal, { requestId: operation, attempt }));
            if (!title) {
                return null;
            }
            // 保存结果不确定时不能撤销。标题可能已落库，由回执补齐扣费。
            discard = false;
            if (!(await store.saveTitle(a, await digest(key), { chat, subject: topic.question, attempt, title }))) {
                discard = true;
                return null;
            }
            await confirm(store, port, key, attempt, AbortSignal.timeout(3000)).catch(() =>
                console.warn("delivery_confirmation_pending"),
            );
            return title;
        } finally {
            if (discard) {
                await port.cancelDelivery(key, attempt, AbortSignal.timeout(3000)).catch(() => undefined);
            }
        }
    }
    return {
        // 标题不影响对话。任何失败都沿用首个问题，不打扰成员。
        async entitle(a: Actor, id: string) {
            role(a, false);
            const chat = parse(z.uuid(), id);
            await limit("title:" + a.name, 30);
            const work = generate(a, chat).catch((error: unknown) => {
                console.warn("chat_title_failed", fault(error).code);
                return null;
            });
            // 页面关闭后仍要完成保存和确认，不能留下未结算的生成。
            waitUntil(work.then(() => undefined));
            return { title: await work };
        },
    };
}
