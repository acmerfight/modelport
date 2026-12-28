import { appendFileSync, lstatSync, openSync, renameSync, statfsSync } from "node:fs";
import { dirname, join } from "node:path";

const MiB = 1024 * 1024;

// Leave headroom for the ledger even if the volume is filled by unrelated files.
function prepare(file: string, bytes: number, limit: number) {
    const { bavail, bsize } = statfsSync(dirname(file));
    if (bytes > limit || bavail * bsize < 16 * MiB + bytes) {
        return false;
    }
    const current = lstatSync(file, { throwIfNoEntry: false });
    if (current && !current.isFile()) {
        return false;
    }
    if (current && current.size + bytes > limit) {
        renameSync(file, file + ".1");
    }
    return true;
}

export function openStartupLog(directory: string) {
    const file = join(directory, "gateway.log");
    try {
        // Only bootstrap messages go to the detached process descriptors.
        if (prepare(file, 16 * 1024, MiB)) {
            return openSync(file, "a", 0o600);
        }
    } catch {}
    return undefined;
}

export function requestJournal(directory: string) {
    const file = join(directory, "requests.jsonl");
    let dropped = 0;
    let lastFailureAt: number | undefined;
    return {
        status: () => ({ dropped, lastFailureAt }),
        write(row: unknown) {
            try {
                const line = JSON.stringify(row) + "\n";
                if (prepare(file, Buffer.byteLength(line), 5 * MiB)) {
                    appendFileSync(file, line, { mode: 0o600 });
                    return;
                }
            } catch {
                // Diagnostics must not fail a response or recursively log a disk error.
            }
            dropped++;
            lastFailureAt = Date.now();
        },
    };
}
