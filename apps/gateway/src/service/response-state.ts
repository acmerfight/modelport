import type { Body, Draft, InputItem, ResponseData } from "../contracts/wire.ts";
import { invalid } from "../domain/api-errors.ts";
import { failure } from "../domain/streaming.ts";

type History = {
    readonly owner: string;
    readonly key: { readonly id: string; readonly source: string; readonly automatic?: boolean };
    readonly model: string;
    readonly items: readonly InputItem[];
    readonly expires: number;
};

// Bounded, identity-scoped history. Restart handoff is opt-in.

const limit = 8 * 1024 * 1024;
export function responseState({ ttl = 15 * 60_000, maxBytes = 32 * 1024 * 1024, maxEntries = 64 } = {}) {
    const entries = new Map<string, History & { readonly bytes: number; readonly timer: NodeJS.Timeout }>();
    const used = () => Array.from(entries.values()).reduce((total, item) => total + item.bytes, 0);
    function drop(id: string) {
        const entry = entries.get(id);
        if (!entry) {
            return;
        }
        clearTimeout(entry.timer);
        entries.delete(id);
    }
    return {
        resume(b: Draft<Body>, owner: string) {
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
        remember(b: Body, key: History["key"], r: ResponseData, owner: string) {
            if (!r.id || !Array.isArray(r.output)) {
                throw failure("invalid_stored_response");
            }
            const input = typeof b.input === "string" ? [{ role: "user", content: b.input }] : b.input;
            if (!input) {
                throw failure("invalid_stored_response");
            }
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
                used() + bytes > maxBytes ||
                entries.size >= maxEntries ||
                ownBytes + bytes > 16 * 1024 * 1024 ||
                mine.length >= 16
            ) {
                const entry = mine.shift();
                if (!entry) {
                    throw failure("history_capacity");
                }
                const [k, v] = entry;
                ownBytes -= v.bytes;
                drop(k);
            }
            const timer = setTimeout(() => drop(id), ttl);
            timer.unref();
            entries.set(id, { owner, key, model: b.model, items, bytes, expires: Date.now() + ttl, timer });
        },
        exportState(): [string, History][] {
            return [...entries].map(([id, { timer, bytes, ...value }]) => [id, value]);
        },
        restore(saved: [string, History][]) {
            for (const [id, value] of saved) {
                const ms = value.expires - Date.now();
                const bytes = Buffer.byteLength(JSON.stringify(value.items));
                if (
                    ms <= 0 ||
                    ms > ttl ||
                    entries.has(id) ||
                    entries.size >= maxEntries ||
                    bytes > limit ||
                    used() + bytes > maxBytes
                ) {
                    continue;
                }
                const timer = setTimeout(() => drop(id), ms);
                timer.unref();
                entries.set(id, { ...value, bytes, timer });
            }
        },
        clear() {
            for (const id of entries.keys()) {
                drop(id);
            }
        },
    };
}
