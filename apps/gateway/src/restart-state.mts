import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";

// Optional handoff for an orderly local restart. No checkpoint on ordinary requests.

export function restartState(path: string, token: string, account: string | undefined) {
    const key = Buffer.from(hkdfSync("sha256", token, account ?? "local", "gateway restart v1", 32));
    return {
        save(value: unknown) {
            const iv = randomBytes(12);
            const cipher = createCipheriv("aes-256-gcm", key, iv);
            const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
            const tmp = path + "." + randomBytes(10).toString("hex");
            try {
                writeFileSync(tmp, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), { flag: "wx", mode: 0o600 });
                renameSync(tmp, path);
            } finally {
                rmSync(tmp, { force: true });
            }
        },
        take() {
            const stat = statSync(path, { throwIfNoEntry: false });
            if (!stat) {
                return;
            }
            try {
                if (!stat.isFile() || stat.size > 104 * 1024 * 1024) {
                    throw Error("Invalid checkpoint");
                }
                const data = readFileSync(path);
                const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
                cipher.setAuthTag(data.subarray(12, 28));
                return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8"));
            } finally {
                rmSync(path, { force: true });
            }
        },
    };
}
