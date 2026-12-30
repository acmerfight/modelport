import { GatewayError } from "../contracts/error.ts";
import { failure } from "../domain/streaming.ts";

// One minute of burst capacity. Book estimated work, reconcile once on terminal
// usage. Independent of monthly points, including for the unmetered local owner.

type Balance = { readonly left: number; readonly at: number };
type Bucket = Balance & { readonly pending: number };
function refill(bucket: Balance, capacity: number, at: number) {
    return Math.min(capacity, bucket.left + ((at - bucket.at) * capacity) / 60000);
}
function settle(bucket: Balance, capacity: number, at: number, change: number): Balance {
    return { left: Math.min(capacity, refill(bucket, capacity, at) + change), at };
}
function allocation(owner: Bucket, global: Balance, tpm: number, userTpm: number, amount: number, at: number) {
    if (amount > Math.min(tpm, userTpm)) {
        return { kind: "oversize" } as const;
    }
    const pool = refill(global, tpm, at) - amount;
    const remaining = refill(owner, userTpm, at) - amount;
    const wait = Math.ceil(60 * Math.max(-pool / tpm, -remaining / userTpm));
    if (wait > 0) {
        return { kind: "limited", wait } as const;
    }
    return {
        kind: "reserved",
        owner: { left: remaining, at, pending: owner.pending + 1 },
        global: { left: pool, at },
    } as const;
}
type RateOptions = { readonly tpm?: number; readonly userTpm?: number; readonly now?: () => number };
export function tokenRate({ tpm = 1500000, userTpm = 600000, now = () => performance.now() }: RateOptions = {}) {
    if (![tpm, userTpm].every((n) => Number.isSafeInteger(n) && n > 0)) {
        throw new GatewayError("invalid_rate", "Invalid token rate");
    }
    const users = new Map<number | string, Bucket>();
    let global: Balance = { left: tpm, at: now() };
    let denied = 0;
    function reserve(id: number | string, n: number) {
        const t = now();
        const result = allocation(users.get(id) ?? { left: userTpm, at: t, pending: 0 }, global, tpm, userTpm, n, t);
        if (result.kind === "oversize") {
            throw failure("token_budget_too_large", 413);
        }
        if (result.kind === "limited") {
            denied++;
            throw Object.assign(failure("token_rate_limited", 429), { wait: result.wait });
        }
        users.set(id, result.owner);
        global = result.global;
        let settled = false;
        return (actual = n) => {
            if (settled) {
                return;
            }
            settled = true;
            const current = users.get(id);
            if (!current) {
                throw new GatewayError("missing_bucket", "Missing token reservation");
            }
            const time = now();
            users.set(id, { ...settle(current, userTpm, time, n - actual), pending: current.pending - 1 });
            global = settle(global, tpm, time, n - actual);
        };
    }
    const timer = setInterval(() => {
        const time = now();
        for (const [id, b] of users) {
            if (!b.pending && refill(b, userTpm, time) === userTpm) {
                users.delete(id);
            }
        }
    }, 60000);
    timer.unref();
    return { reserve, status: () => ({ tpm, userTpm, denied }), close: () => clearInterval(timer) };
}
