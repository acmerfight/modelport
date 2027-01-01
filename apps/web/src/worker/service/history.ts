import { z } from "zod";
import { rename, stopping, turnLimit } from "../../shared/contracts/api.ts";
import type { Actor, Store } from "../contracts/ports.ts";
import { Fault } from "../domain/error.ts";

import { parse, role } from "./access.ts";
export function history(
    store: Store,
    recover: (owner: string, signal: AbortSignal) => Promise<boolean>,
    cancelDelivery: (actor: Actor, attempt: string) => void,
) {
    return {
        async threads(a: Actor, signal: AbortSignal) {
            role(a, false);
            const rows = await store.threads(a);
            if (rows.some((row) => row.pending) && (await recover(a.name, signal))) {
                return store.threads(a);
            }
            return rows;
        },
        search(a: Actor, body: unknown) {
            role(a, false);
            const { q } = parse(z.strictObject({ q: z.string().trim().min(1).max(90) }), body);
            return store.threads(a, q);
        },
        async image(a: Actor, id: string) {
            role(a, false);
            const jpeg = await store.image(a, parse(z.uuid(), id));
            if (!jpeg) {
                throw new Fault(404, "missing");
            }
            return Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0));
        },
        async history(a: Actor, id: string) {
            role(a, false);
            const rows = await store.turns(a, parse(z.uuid(), id));
            if (!rows.length) {
                throw new Fault(404, "missing");
            }
            return rows;
        },
        async rename(a: Actor, id: string, body: unknown) {
            role(a, false);
            const { title } = parse(rename, body);
            if (!(await store.rename(a, parse(z.uuid(), id), title))) {
                throw new Fault(404, "missing");
            }
        },
        async remove(a: Actor, id: string, revisions: readonly string[]) {
            role(a, false);
            const [revision] = parse(
                z
                    .array(
                        z
                            .string()
                            .regex(/^[1-9][0-9]*$/)
                            .transform(Number)
                            .pipe(z.int().max(turnLimit)),
                    )
                    .max(1),
                revisions,
            );
            const outcome = await store.remove(a, parse(z.uuid(), id), revision);
            if (outcome === "changed") {
                throw new Fault(409, "changed");
            }
            if (outcome === "missing") {
                throw new Fault(404, "missing");
            }
        },
        async cancel(a: Actor, body: unknown) {
            role(a, false);
            const { answer, ...attempt } = parse(stopping, body);
            const result = await store.cancel(a, attempt, answer?.trim() ? answer : undefined);
            if (typeof result === "object") {
                cancelDelivery(a, result.attempt);
            }
            if (result === "committed") {
                throw new Fault(409, "changed");
            }
            return answer === undefined ? undefined : { kept: typeof result === "object" && Boolean(answer.trim()) };
        },
    };
}
