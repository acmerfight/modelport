import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

import { localSetup } from "../src/shared/locale/zh.ts";

const file = new URL("../.dev.vars", import.meta.url);
if (!existsSync(file)) {
    const generate = () => randomBytes(32).toString("base64url");
    const values = [
        `ADMIN_PASSWORD=${generate()}`,
        `API_KEY_ENCRYPTION_KEY=${generate()}`,
        "MODELPORT_URL=http://127.0.0.1:18741/v1",
        `MODELPORT_MANAGEMENT_KEY=mp-admin-${randomBytes(32).toString("hex")}`,
    ];
    writeFileSync(file, values.join("\n") + "\n", {
        flag: "wx",
        mode: 0o600,
    });
    console.log(localSetup.created);
} else {
    console.log(localSetup.existing);
}
console.log(localSetup.connect);
