import type { RawUsage } from "../contracts/wire.ts";

// This clock measures silence, including the wait for upstream response headers.
export function idleClock(ms = 120_000, parent?: AbortSignal, code = "upstream_idle_timeout") {
    if (!Number.isInteger(ms) || ms < 1 || ms > 2147483647) {
        throw Error("Invalid stream idle timeout");
    }
    const controller = new AbortController();
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    const timer = setTimeout(
        () =>
            controller.abort(
                Object.assign(new Error("Upstream idle timeout"), {
                    status: 504,
                    code,
                }),
            ),
        ms,
    );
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

// Report only a bounded protocol identifier, never the remote message or request body.
export function failure(code: unknown, status = 502) {
    const safe = typeof code === "string" && /^[a-z][a-z0-9_.-]{0,63}$/i.test(code ?? "") ? code : "upstream_error";
    return Object.assign(new Error(safe), { code: safe, status });
}

export function readUsage(u?: RawUsage | null) {
    const number = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null);
    if (!u || typeof u !== "object") {
        return null;
    }
    const input = number(u.input_tokens);
    const output = number(u.output_tokens);
    const cached = number(u.input_tokens_details?.cached_tokens);
    const total = number(u.total_tokens) ?? (input !== null && output !== null ? input + output : null);
    if (input === null && output === null && total === null) {
        return null;
    }
    const details = u.input_tokens_details;
    const writes = details?.cache_write_tokens_details;
    const short = number(writes?.ttl_30m_tokens),
        long = number(writes?.ttl_12h_tokens);
    const written = number(details?.cache_write_tokens) ?? (short !== null && long !== null ? short + long : null);
    const reasoning = number(u.output_tokens_details?.reasoning_tokens);
    const invalid =
        [
            u.total_tokens,
            details?.cached_tokens,
            details?.cache_write_tokens,
            writes?.ttl_30m_tokens,
            writes?.ttl_12h_tokens,
            u.output_tokens_details?.reasoning_tokens,
        ].some((x) => x != null && number(x) === null) ||
        (input !== null && output !== null && total !== input + output) ||
        (written !== null && (short ?? 0) + (long ?? 0) > written) ||
        (cached !== null && input !== null && cached > input) ||
        (written !== null && input !== null && written + (cached ?? 0) > input) ||
        (written !== null && short !== null && long !== null && short + long !== written) ||
        (reasoning !== null && output !== null && reasoning > output);
    return {
        input,
        output,
        total,
        cached: input !== null && cached !== null && cached <= input ? cached : null,
        ...(details?.cache_write_tokens != null || writes ? { written, write30m: short, write12h: long } : {}),
        ...(reasoning !== null ? { reasoning } : {}),
        ...(invalid ? { inconsistent: true } : {}),
    };
}
