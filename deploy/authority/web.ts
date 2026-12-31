import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { env } from "node:process";

const endpoint =
    "https://api.cloudflare.com/client/v4/accounts/" +
    env.CLOUDFLARE_ACCOUNT_ID +
    "/d1/database/" +
    env.D1_DATABASE_ID +
    "/query";
const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
        sql: "SELECT name,digest,access FROM members WHERE email IS NOT NULL ORDER BY CAST(substr(name,3) AS INTEGER)",
    }),
});
if (!response.ok) {
    throw new Error("D1 binding audit unavailable");
}
const data = await response.json();
const rows = data.result?.[0]?.results;
if (!data.success || !data.result?.[0]?.success || !Array.isArray(rows)) {
    throw new Error("Invalid D1 binding audit");
}
const digest = createHash("sha256");
for (const row of rows) {
    if (
        !/^m-[1-9][0-9]*$/.test(row.name) ||
        !/^[a-zA-Z0-9+/]{43}=$/.test(row.digest) ||
        !["active", "disabled"].includes(row.access)
    ) {
        throw new Error("Resolve pending membership operations before changing authority");
    }
    digest.update([row.name, row.digest, Number(row.access === "disabled")].join(":") + "\n");
}
const active = rows.filter((row) => row.access === "active").length;
console.log("Web bindings:", active, "active,", rows.length - active, "disabled");
appendFileSync(env.GITHUB_OUTPUT, "bindings=" + digest.digest("hex") + "\n");
