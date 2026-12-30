import type { Provider, Store } from "../contracts/ports.ts";
import { Fault } from "../domain/error.ts";
import { reveal } from "../domain/secrets.ts";

export async function retrySuspensions(store: Store, port: Provider, secret: string, at: number, parent?: AbortSignal) {
    const timeout = AbortSignal.timeout(30000);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    signal.throwIfAborted();
    const batch = await store.claimSuspensions(at);
    const results = await Promise.allSettled(
        batch.map(async ({ name, version, cipher }) => {
            signal.throwIfAborted();
            const id = Number(name.slice(2));
            const web = await reveal(secret, name, cipher);
            const result = await port.manage({ action: "disable", id, web, version }, signal);
            signal.throwIfAborted();
            if (result.id !== id) {
                throw new Fault(409, "access_changed");
            }
            await store.confirmSuspension(name, version);
        }),
    );
    return results.every((r) => r.status === "fulfilled");
}
