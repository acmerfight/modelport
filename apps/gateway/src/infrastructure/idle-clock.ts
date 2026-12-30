import { GatewayError } from "../contracts/error.ts";
import { failure } from "../domain/streaming.ts";
// This clock measures silence, including the wait for upstream response headers.
export function idleClock(ms = 120_000, parent?: AbortSignal, code = "upstream_idle_timeout") {
    if (!Number.isInteger(ms) || ms < 1 || ms > 2147483647) {
        throw new GatewayError("invalid_idle_timeout", "Invalid stream idle timeout");
    }
    const controller = new AbortController();
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(failure(code, 504)), ms);
    timer.unref();
    return {
        signal,
        touch() {
            if (!signal.aborted) {
                timer.refresh();
            }
        },
        stop() {
            clearTimeout(timer);
        },
    };
}
