export const defaultCapacity = 6;
export const defaultPerUser = 2;

type State = { readonly limit: number; readonly cooldown: number; readonly fast: number; readonly slow: number };
type Sample = {
    readonly long: boolean;
    readonly completed?: boolean;
    readonly overload?: boolean;
    readonly ttft?: number;
};

// Output duration and local queue time would penalize healthy long streams.
export function adjustLimit(state: State, sample: Sample, capacity: number, now: number): State {
    if (now < state.cooldown) {
        return state;
    }
    const floor = Math.min(2, capacity);
    const reset = (limit: number) => ({ limit, cooldown: now + 10000, slow: 0, fast: 0 });
    if (sample.overload) {
        return reset(Math.max(floor, Math.floor(state.limit * 0.7)));
    }
    const ttft = sample.ttft ?? 0;
    if (!sample.completed || sample.long || !(ttft > 0)) {
        return state;
    }
    const slow = ttft > 6000 ? state.slow + 1 : 0;
    const fast = ttft < 4000 ? state.fast + 1 : 0;
    if (fast >= 6 && state.limit < capacity) {
        return reset(state.limit + 1);
    }
    if (slow >= 3) {
        return reset(Math.max(floor, state.limit - 1));
    }
    return { ...state, slow, fast };
}

export function longSlotsFull(inFlight: number, limit: number) {
    return inFlight >= Math.max(1, limit - 2);
}
export function priority(long: boolean, waited: number, waitMs: number, full: boolean) {
    if (!long || waited >= Math.min(5000, waitMs / 2)) {
        return { kind: "ready" } as const;
    }
    const grace = Math.min(1500, waitMs / 4);
    if (full && waited < grace) {
        return { kind: "delay", ms: grace - waited } as const;
    }
    return { kind: "fallback" } as const;
}
