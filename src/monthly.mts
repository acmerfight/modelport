import { parseArgs } from "node:util";
import { plan } from "./domain/pricing.mts";
import { labels } from "./locale/zh.mts";
import { openMonthly } from "./service/monthly.mts";

export { budgetFor, estimateInput, meteredModel, microPoints, nextMonth } from "./domain/pricing.mts";
export { openMonthly, plan };

function parseLimits(args: string[]) {
    try {
        const option = { type: "string", multiple: true } as const;
        const { values } = parseArgs({ args, options: { points: option, concurrency: option } });
        function integer(values: string[]) {
            const value = values[0];
            if (values.length !== 1 || !value || !/^[1-9][0-9]*$/.test(value)) {
                throw Error(labels.invalid_limits);
            }
            return Number(value);
        }
        return {
            ...(values.points && { points: integer(values.points) }),
            ...(values.concurrency && { concurrency: integer(values.concurrency) }),
        };
    } catch {
        throw Error(labels.invalid_limits);
    }
}

if (import.meta.main) {
    process.umask(0o077);
    const [cmd, name, ...extra] = process.argv.slice(2);
    if (!cmd || cmd === "plan") {
        console.log(JSON.stringify(plan));
    } else if (
        !name ||
        !["issue", "set", "status", "pending", "renew", "revoke"].includes(cmd) ||
        (extra.length && !["issue", "set", "renew"].includes(cmd))
    ) {
        console.error(labels.usage);
        process.exitCode = 1;
    } else {
        const db = await openMonthly();
        try {
            if (cmd === "issue") {
                if (!process.stdout.isTTY) {
                    throw Error(labels.terminalOnly);
                }
                const { key } = db.issue(name, parseLimits(extra));
                console.log(labels.save);
                console.log(key);
            } else if (cmd === "set") {
                db.setLimits(name, parseLimits(extra));
            } else if (cmd === "renew") {
                db.renew(name, parseLimits(extra));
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
