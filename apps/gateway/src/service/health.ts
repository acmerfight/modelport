import { failure } from "../domain/streaming.ts";

// Passive health: no background calls, no model retries. A single probe may
// proceed after the cooldown; a stale concurrent success cannot close a trip.

type Health = {
    readonly failures: number;
    readonly circuit: { readonly kind: "closed" } | { readonly kind: "open" | "probing"; readonly until: number };
    readonly generation: number;
    readonly success?: number;
    readonly failed?: number;
};
function outcomeState(s: Health, outcome: string, at: number, threshold: number, delay: number): Health {
    if (outcome === "completed" || outcome === "incomplete") {
        return { ...s, circuit: { kind: "closed" }, success: at, failures: 0 };
    }
    if (/^5\d\d$/.test(outcome)) {
        const failures = s.failures + 1;
        const open = failures >= threshold;
        return {
            ...s,

            failed: at,
            failures,
            circuit: open ? { kind: "open", until: at + delay } : { kind: "closed" },
            generation: s.generation + Number(open),
        };
    }
    return s.circuit.kind === "probing" ? { ...s, circuit: { kind: "open", until: s.circuit.until } } : s;
}
export function providerHealth({ now = Date.now, threshold = 3, delay = 15000 } = {}) {
    const states = new Map<string, Health>();
    function status(model: string) {
        const s = states.get(model);
        if (!s) {
            return { state: "unknown" };
        }
        const at = now();
        const until = s.circuit.kind === "closed" ? 0 : s.circuit.until;
        return {
            state:
                s.circuit.kind !== "closed"
                    ? until > at
                        ? "open"
                        : "probe"
                    : s.failures
                      ? "degraded"
                      : s.success
                        ? "healthy"
                        : "unknown",
            failures: s.failures,
            retry_ms: Math.max(0, until - at),
            last_success: s.success,
            last_failure: s.failed,
        };
    }
    function start(model: string) {
        const s: Health = states.get(model) ?? { failures: 0, circuit: { kind: "closed" }, generation: 0 };
        const at = now();
        if (s.circuit.kind !== "closed" && (s.circuit.until > at || s.circuit.kind === "probing")) {
            throw Object.assign(failure("provider_circuit_open", 503), {
                wait: Math.max(1, Math.ceil((s.circuit.until - at) / 1000)),
            });
        }
        states.set(
            model,
            s.circuit.kind === "open" ? { ...s, circuit: { kind: "probing", until: s.circuit.until } } : s,
        );
        return (outcome: string) => {
            const current = states.get(model);
            if (current && s.generation === current.generation) {
                states.set(model, outcomeState(current, outcome, now(), threshold, delay));
            }
        };
    }
    return { status, start };
}
