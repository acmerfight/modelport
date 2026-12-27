import { plan } from "./domain/pricing.mts";
import { labels } from "./locale/zh.mts";
import { openMonthly } from "./service/monthly.mts";

export { budgetFor, estimateInput, meteredModel, microPoints, nextMonth } from "./domain/pricing.mts";
export { openMonthly, plan };

if (import.meta.main) {
    process.umask(0o077);
    const [cmd, name, ...extra] = process.argv.slice(2);
    if (!cmd || cmd === "plan") {
        console.log(JSON.stringify(plan));
    } else if (!name || extra.length || !["issue", "status", "pending", "renew", "revoke"].includes(cmd)) {
        console.error(labels.usage);
        process.exitCode = 1;
    } else {
        const db = await openMonthly();
        try {
            if (cmd === "issue") {
                if (!process.stdout.isTTY) {
                    throw Error(labels.terminalOnly);
                }
                console.log(labels.save);
                console.log(db.issue(name).key);
            } else if (cmd === "renew") {
                db.renew(name);
            } else if (cmd === "revoke") {
                db.revoke(name);
            }
            console.log(
                cmd === "revoke"
                    ? labels.revoked
                    : JSON.stringify(cmd === "pending" ? db.listPending(name) : db.status(name), null, 2),
            );
        } catch (error) {
            console.error(error instanceof Error ? error.message : String(error));
            process.exitCode = 1;
        } finally {
            db.close();
        }
    }
}
