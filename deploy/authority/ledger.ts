import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
const db = new DatabaseSync("/data/modelport/monthly.sqlite", { readOnly: true });
db.exec("BEGIN");
if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok" || db.prepare("PRAGMA foreign_key_check").get()) {
    throw new Error("Ledger integrity check failed");
}
const bindings = createHash("sha256");
let active = 0;
let disabled = 0;
for (const row of db
    .prepare("SELECT member,w.key_hash,revoked FROM web_access w JOIN members ON members.id=w.member ORDER BY member")
    .iterate()) {
    if (!/^[a-f0-9]{64}$/.test(row.key_hash) || ![0, 1].includes(row.revoked)) {
        throw new Error("Invalid ledger binding");
    }
    if (row.revoked) {
        disabled++;
    } else {
        active++;
    }
    bindings.update(
        ["m-" + row.member, Buffer.from(row.key_hash, "hex").toString("base64"), row.revoked].join(":") + "\n",
    );
}
const credentials = createHash("sha256");
for (const query of [
    "SELECT id,key_hash,revoked,key_version FROM members ORDER BY id",
    "SELECT key_hash,member,ends FROM key_expirations ORDER BY key_hash",
    "SELECT member,policy FROM key_policies ORDER BY member",
    "SELECT id,member,starts,ends,allowance FROM periods ORDER BY id",
]) {
    for (const row of db.prepare(query).iterate()) {
        credentials.update(JSON.stringify(row) + "\n");
    }
}
db.close();
console.error("Gateway bindings:", active, "active,", disabled, "disabled");
console.log("AUTHORITY", bindings.digest("hex"), credentials.digest("hex"));
