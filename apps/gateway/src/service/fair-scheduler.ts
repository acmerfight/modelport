import { GatewayError } from "../contracts/error.ts";
import { adjustLimit, defaultCapacity, defaultPerUser } from "../domain/concurrency.ts";
import { failure } from "../domain/streaming.ts";

type Release = (sample: Omit<Parameters<typeof adjustLimit>[1], "long">) => void;
type Job = {
    readonly long: boolean;
    readonly at: number;
    readonly resolve: (release: Release) => void;
    readonly cancel: (reason: unknown) => void;
    readonly detach: () => void;
};

// Round-robin by authenticated identity. Preserve FIFO within each identity.

export function fairScheduler(
    {
        capacity = defaultCapacity,
        perUser = defaultPerUser,
        maxQueued = 48,
        maxPerUser = 8,
        waitMs = 20000,
        adaptive = true,
        prioritize = true,
        now = () => performance.now(),
    } = {},
    concurrency?: (id: number) => number | undefined,
) {
    if (
        ![capacity, perUser, waitMs].every((n) => Number.isSafeInteger(n) && n > 0) ||
        ![maxQueued, maxPerUser].every((n) => Number.isSafeInteger(n) && n >= 0)
    ) {
        throw new GatewayError("invalid_schedule", "Invalid scheduling limits");
    }
    const active = new Map<string | number, number>(),
        queues = new Map<string | number, Job[]>();
    const counters = {
        peakRunning: 0,
        peakWaiting: 0,
        queued: 0,
        rejectedUser: 0,
        rejectedGlobal: 0,
        timedOut: 0,
        reductions: 0,
        recoveries: 0,
    };
    let running = 0,
        waiting = 0,
        closed = false;
    let state = { limit: capacity, cooldown: 0, fast: 0, slow: 0 },
        longRunning = 0,
        wake: NodeJS.Timeout | undefined;
    // Reload on contention so a queued key sees edits from the separate CLI process.
    function limitFor(who: string | number) {
        return (typeof who === "number" ? concurrency?.(who) : undefined) ?? perUser;
    }
    function atLimit(who: string | number) {
        const count = active.get(who) ?? 0;
        if (count === 0) {
            return false;
        }
        return count >= limitFor(who);
    }
    function feedback(sample: Parameters<typeof adjustLimit>[1]) {
        if (!adaptive || closed) {
            return;
        }
        const next = adjustLimit(state, sample, capacity, now());
        if (next.limit < state.limit) {
            counters.reductions++;
        }
        if (next.limit > state.limit) {
            counters.recoveries++;
        }
        state = next;
    }
    // Lend reserved slots to long work after a short grace period. Age waiting
    // jobs into normal rotation so a stream of short requests cannot starve them.
    const grace = Math.min(1500, waitMs / 4);
    const age = Math.min(5000, waitMs / 2);
    function pump() {
        clearTimeout(wake);
        while (!closed && running < state.limit && waiting) {
            let pick: string | number | undefined,
                fallback: string | number | undefined,
                delay = Infinity;
            const time = now();
            for (const [who, q] of queues) {
                const head = q[0];
                if (!head) {
                    continue;
                }
                try {
                    if (atLimit(who)) {
                        continue;
                    }
                } catch {
                    head.cancel(failure("ledger_unavailable", 503));
                    continue;
                }
                if (!head.long || time - head.at >= age) {
                    pick = who;
                    break;
                }
                if (longRunning >= Math.max(1, state.limit - 2) && time - head.at < grace) {
                    delay = Math.min(delay, grace - (time - head.at));
                    continue;
                }
                fallback ??= who;
            }
            pick ??= fallback;
            if (pick === undefined) {
                if (Number.isFinite(delay)) {
                    wake = setTimeout(pump, Math.ceil(delay));
                }
                break;
            }
            const who = pick,
                q = queues.get(who),
                count = active.get(who) ?? 0;
            if (!q) {
                throw new GatewayError("missing_queue", "Missing queue");
            }
            const job = q.shift();
            if (!job) {
                throw new GatewayError("missing_job", "Missing job");
            }
            queues.delete(who);
            if (q.length) {
                queues.set(who, q);
            }
            waiting--;
            running++;
            if (job.long) {
                longRunning++;
            }
            counters.peakRunning = Math.max(counters.peakRunning, running);
            active.set(who, count + 1);
            job.detach();
            let released = false;
            job.resolve((sample) => {
                if (released) {
                    return;
                }
                released = true;
                running--;
                if (job.long) {
                    longRunning--;
                }
                feedback({ ...sample, long: job.long });
                const left = (active.get(who) ?? 1) - 1;
                if (left) {
                    active.set(who, left);
                } else {
                    active.delete(who);
                }
                pump();
            });
        }
    }
    function acquire(who: string | number, signal: AbortSignal, heavy = false) {
        const long = prioritize && heavy;
        if (closed) {
            return Promise.reject(failure("gateway_closing", 503));
        }
        if (signal.aborted) {
            return Promise.reject(signal.reason);
        }
        const q = queues.get(who) ?? [];
        let mustWait: boolean;
        try {
            mustWait =
                q.length > 0 ||
                running >= state.limit ||
                (long && longRunning >= Math.max(1, state.limit - 2)) ||
                atLimit(who);
        } catch {
            return Promise.reject(failure("ledger_unavailable", 503));
        }
        if (mustWait && (waiting >= maxQueued || q.length >= maxPerUser)) {
            if (q.length >= maxPerUser) {
                counters.rejectedUser++;
            } else {
                counters.rejectedGlobal++;
            }
            return Promise.reject(failure("gateway_busy", 429));
        }
        return new Promise<Release>((resolve, reject) => {
            const cancel = (reason: unknown) => {
                const i = q.indexOf(job);
                if (i < 0) {
                    return;
                }
                if (reason instanceof Error && "code" in reason && reason.code === "queue_timeout") {
                    counters.timedOut++;
                }
                q.splice(i, 1);
                if (!q.length) {
                    queues.delete(who);
                }
                waiting--;
                job.detach();
                reject(reason);
                pump();
            };
            const abort = () => cancel(signal.reason);
            const timer = setTimeout(() => cancel(failure("queue_timeout", 429)), waitMs);
            const job = {
                long,
                at: now(),
                resolve,
                cancel,
                detach() {
                    clearTimeout(timer);
                    signal.removeEventListener("abort", abort);
                },
            };
            q.push(job);
            queues.set(who, q);
            waiting++;
            if (mustWait) {
                counters.queued++;
                counters.peakWaiting = Math.max(counters.peakWaiting, waiting);
            }
            signal.addEventListener("abort", abort, { once: true });
            pump();
        });
    }
    return {
        acquire,
        limitFor,
        status: () => ({
            running,
            waiting,
            capacity,
            limit: state.limit,
            longRunning,
            perUser,
            maxQueued,
            maxPerUser,
            waitMs,
            ...counters,
        }),
        close() {
            closed = true;
            clearTimeout(wake);
            for (const q of [...queues.values()]) {
                for (const job of [...q]) {
                    job.cancel(failure("gateway_closing", 503));
                }
            }
        },
    };
}
