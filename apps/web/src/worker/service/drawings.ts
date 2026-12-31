import type { Provider, Store } from "../contracts/ports.ts";
import { reveal } from "./secrets.ts";

// 网页断开或 Worker 重启后，只读取原请求的结果，绝不重新推理。
export async function recoverDrawings(
    store: Store,
    port: Provider,
    secret: string,
    owner?: string,
    parent?: AbortSignal,
) {
    const timeout = AbortSignal.timeout(owner ? 3000 : 15000);
    const signal = parent ? AbortSignal.any([timeout, parent]) : timeout;
    const batch = await store.drawings(Date.now(), owner);
    const results = await Promise.allSettled(
        batch.map(async (item) => {
            signal.throwIfAborted();
            const key = await reveal(secret, item.owner, item.cipher);
            const saved = await port.drawing(key, item.attempt, signal);
            signal.throwIfAborted();
            if (!saved) {
                return false;
            }
            return store.saveImage(item.owner, item.digest, item.attempt, saved.text, saved.result);
        }),
    );
    parent?.throwIfAborted();
    if (results.some((r) => r.status === "rejected")) {
        console.warn("drawing_recovery_failed");
    }
    return results.some((r) => r.status === "fulfilled" && r.value);
}
