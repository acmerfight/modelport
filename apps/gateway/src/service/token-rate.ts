import { GatewayError } from "../contracts/error.ts";
import { failure } from "../domain/streaming.ts";

// One minute of burst capacity. Book estimated work, reconcile once on terminal
// usage. Independent of monthly points, including for the unmetered local owner.

class Bucket {
    left: number;
    at: number;
    pending = 0;
    constructor(capacity: number, at: number) {
        this.left = capacity;
        this.at = at;
    }
}
type RateOptions = { readonly tpm?: number; readonly userTpm?: number; readonly now?: () => number };
export function tokenRate({ tpm = 1500000, userTpm = 600000, now = () => performance.now() }: RateOptions = {}) {
    if (![tpm, userTpm].every((n) => Number.isSafeInteger(n) && n > 0)) {
        throw new GatewayError("invalid_rate", "Invalid token rate");
    }
    const users = new Map<number | string, Bucket>(),
        global = new Bucket(tpm, now());
    let denied = 0;
    function refill(b: Bucket, cap: number, t: number) {
        b.left = Math.min(cap, b.left + ((t - b.at) * cap) / 60000);
        b.at = t;
    }
    function reserve(id: number | string, n: number) {
        const t = now();
        const user = users.get(id) ?? new Bucket(userTpm, t);
        refill(global, tpm, t);
        refill(user, userTpm, t);
        if (n > Math.min(tpm, userTpm)) {
            throw failure("token_budget_too_large", 413);
        }
        const wait = Math.ceil(60 * Math.max((n - global.left) / tpm, (n - user.left) / userTpm));
        if (wait > 0) {
            denied++;
            throw Object.assign(failure("token_rate_limited", 429), { wait });
        }
        users.set(id, user);
        global.left -= n;
        user.left -= n;
        user.pending++;
        let settled = false;
        return (actual = n) => {
            if (settled) {
                return;
            }
            settled = true;
            const time = now();
            refill(global, tpm, time);
            refill(user, userTpm, time);
            user.pending--;
            global.left = Math.min(tpm, global.left + n - actual);
            user.left = Math.min(userTpm, user.left + n - actual);
        };
    }
    const timer = setInterval(() => {
        for (const [id, b] of users) {
            refill(b, userTpm, now());
            if (!b.pending && b.left === userTpm) {
                users.delete(id);
            }
        }
    }, 60000);
    timer.unref();
    return { reserve, status: () => ({ tpm, userTpm, denied }), close: () => clearInterval(timer) };
}
