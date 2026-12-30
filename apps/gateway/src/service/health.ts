import { failure } from "../domain/streaming.ts";

// Passive health: no background calls, no model retries. A single probe may
// proceed after the cooldown; a stale concurrent success cannot close a trip.

export function providerHealth({ now = Date.now, threshold = 3, delay = 15000 } = {}) {
    const states = new Map<
        string,
        { failures: number; until: number; generation: number; success?: number; failed?: number; probing?: boolean }
    >();
    function status(model: string) {
        const s = states.get(model);
        if (!s) {
            return { state: "unknown" };
        }
        return {
            state: s.until
                ? s.until > now()
                    ? "open"
                    : "probe"
                : s.failures
                  ? "degraded"
                  : s.success
                    ? "healthy"
                    : "unknown",
            failures: s.failures,
            retry_ms: Math.max(0, s.until - now()),
            last_success: s.success,
            last_failure: s.failed,
        };
    }
    function start(model: string) {
        if (!states.has(model)) {
            states.set(model, { failures: 0, until: 0, generation: 0 });
        }
        const s = states.get(model);
        if (!s) {
            throw Error("Missing health state");
        }
        if (s.until > now() || s.probing) {
            throw Object.assign(failure("provider_circuit_open", 503), {
                wait: Math.max(1, Math.ceil((s.until - now()) / 1000)),
            });
        }
        const gen = s.generation;
        if (s.until) {
            s.probing = true;
        }
        return (outcome: string) => {
            if (gen !== s.generation) {
                return;
            }
            s.probing = false;
            if (outcome === "completed" || outcome === "incomplete") {
                s.success = now();
                s.until = 0;
                s.failures = 0;
            } else if (/^5\d\d$/.test(outcome)) {
                s.failed = now();
                if (++s.failures >= threshold) {
                    s.until = now() + delay;
                    s.generation++;
                }
            }
        };
    }
    return { status, start };
}
