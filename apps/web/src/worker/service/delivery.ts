import type { Provider, Store } from "../contracts/ports.ts";
import { reveal } from "./secrets.ts";

// 确认可以重复。只有网关给出终态才能删除本地回执。
export async function confirm(store: Store, port: Provider, key: string, attempt: string, signal: AbortSignal) {
    await port.acknowledge(key, attempt, signal);
    await store.acknowledged(attempt);
}

export async function recoverDeliveries(
    store: Store,
    port: Provider,
    secret: string,
    owner?: string,
    parent?: AbortSignal,
) {
    const timeout = AbortSignal.timeout(owner ? 3000 : 15000);
    const signal = parent ? AbortSignal.any([timeout, parent]) : timeout;
    const at = Date.now();
    const batch = await store.deliveries(at, owner);
    const receipts = owner ? [] : await store.receipts(at);
    const results = await Promise.allSettled([
        ...receipts.map(async (item) => {
            signal.throwIfAborted();
            const key = await reveal(secret, item.owner, item.cipher);
            await confirm(store, port, key, item.attempt, signal);
            return false;
        }),
        ...batch.map(async (item) => {
            signal.throwIfAborted();
            const key = await reveal(secret, item.owner, item.cipher);
            const saved = await port.result(item.mode, key, item.attempt, signal);
            signal.throwIfAborted();
            if (!saved || !(await store.saveResult(item.owner, item.digest, item.attempt, saved.text, saved.result))) {
                return false;
            }
            await confirm(store, port, key, item.attempt, signal).catch(() =>
                console.warn("delivery_confirmation_pending"),
            );
            return true;
        }),
    ]);
    parent?.throwIfAborted();
    if (results.some((r) => r.status === "rejected")) {
        console.warn("delivery_recovery_failed");
    }
    return results.some((r) => r.status === "fulfilled" && r.value);
}
