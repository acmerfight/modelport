import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { GatewayError } from "../contracts/error.ts";

const ivLength = 12;
const authTagLength = 16;
const headerLength = ivLength + authTagLength;
export function restartState(path: string, token: string, account: string | undefined) {
    const key = Buffer.from(hkdfSync("sha256", token, account ?? "local", "gateway restart v1", 32));
    return {
        save(value: unknown) {
            const iv = randomBytes(ivLength);
            const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength });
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
                if (!stat.isFile() || stat.size <= headerLength || stat.size > 104 * 1024 * 1024) {
                    throw new GatewayError("invalid_checkpoint", "Invalid checkpoint");
                }
                const data = readFileSync(path);
                const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, ivLength), { authTagLength });
                cipher.setAuthTag(data.subarray(ivLength, headerLength));
                return JSON.parse(
                    Buffer.concat([cipher.update(data.subarray(headerLength)), cipher.final()]).toString("utf8"),
                );
            } finally {
                rmSync(path, { force: true });
            }
        },
    };
}
