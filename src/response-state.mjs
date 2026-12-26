// Bounded, identity-scoped history. Restart handoff is opt-in.
import { invalid } from "./api-errors.mjs";
import { failure } from "./streaming.mjs";

const limit = 8 * 1024 * 1024;
export function responseState({ ttl = 15 * 60_000, maxBytes = 32 * 1024 * 1024, maxEntries = 64 } = {}) {
    const entries = new Map();
    let used = 0;
    function drop(id) {
        const entry = entries.get(id);
        if (!entry) {
            return;
        }
        clearTimeout(entry.timer);
        entries.delete(id);
        used -= entry.bytes;
    }
    return {
        resume(b, owner) {
            if (b.previous_response_id == null) {
                return;
            }
            const entry = entries.get(JSON.stringify([owner, b.previous_response_id]));
            if (!entry || entry.model !== b.model || entry.expires <= Date.now()) {
                invalid("previous_response_not_found", "previous_response_id");
            }
            const extra =
                b.input == null ? [] : typeof b.input === "string" ? [{ role: "user", content: b.input }] : b.input;
            if (!Array.isArray(extra)) {
                invalid("invalid_input", "input");
            }
            b.input = [...entry.items, ...extra];
            if (Buffer.byteLength(JSON.stringify(b.input)) > limit) {
                invalid("request_too_large", "input", 413);
            }
            delete b.previous_response_id;
            return entry.key;
        },
        remember(b, key, r, owner) {
            if (!r.id || !Array.isArray(r.output)) {
                throw failure("invalid_stored_response");
            }
            const input = typeof b.input === "string" ? [{ role: "user", content: b.input }] : b.input;
            const items = [...input, ...r.output];
            const bytes = Buffer.byteLength(JSON.stringify(items));
            if (bytes > Math.min(limit, maxBytes)) {
                throw failure("stored_response_too_large");
            }
            const id = JSON.stringify([owner, r.id]);
            drop(id);
            const mine = [...entries].filter(([, v]) => v.owner === owner);
            let ownBytes = mine.reduce((sum, [, v]) => sum + v.bytes, 0);
            // An account may rotate its own history, never evict someone else's.
            while (
                used + bytes > maxBytes ||
                entries.size >= maxEntries ||
                ownBytes + bytes > 16 * 1024 * 1024 ||
                mine.length >= 16
            ) {
                if (!mine.length) {
                    throw failure("history_capacity");
                }
                const [k, v] = mine.shift();
                ownBytes -= v.bytes;
                drop(k);
            }
            const timer = setTimeout(() => drop(id), ttl);
            timer.unref();
            entries.set(id, { owner, key, model: b.model, items, bytes, expires: Date.now() + ttl, timer });
            used += bytes;
        },
        exportState() {
            return [...entries].map(([id, { timer, ...value }]) => [id, value]);
        },
        restore(saved) {
            for (const [id, value] of saved) {
                const ms = value.expires - Date.now();
                if (ms <= 0 || ms > ttl || entries.size >= maxEntries || used + value.bytes > maxBytes) {
                    continue;
                }
                const timer = setTimeout(() => drop(id), ms);
                timer.unref();
                entries.set(id, { ...value, timer });
                used += value.bytes;
            }
        },
        clear() {
            for (const id of entries.keys()) {
                drop(id);
            }
        },
    };
}
