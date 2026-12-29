import type { Provider, Store } from "../contracts/ports.mts";
import { Fault } from "../domain/error.mts";
import { reveal } from "../domain/secrets.mts";

export async function retrySuspensions(store: Store, port: Provider, secret: string, at: number) {
    const batch = await store.claimSuspensions(at);
    const results = await Promise.allSettled(
        batch.map(async ({ name, version, cipher }) => {
            const id = Number(name.slice(2));
            const web = await reveal(secret, name, cipher);
            const result = await port.manage({ action: "disable", id, web, version }, new AbortController().signal);
            if (result.id !== id) {
                throw new Fault(409, "access_changed");
            }
            await store.confirmSuspension(name, version);
        }),
    );
    return results.every((r) => r.status === "fulfilled");
}
