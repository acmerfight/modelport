import { parseArgs } from "node:util";
import { plan } from "./domain/pricing.mts";
import { labels } from "./locale/zh.mts";
import { openMonthly } from "./service/monthly.mts";

export { budgetFor, estimateInput, meteredModel, microPoints, nextMonth } from "./domain/pricing.mts";
export { openMonthly, plan };

function parseLimits(args: string[], issuing = false) {
    try {
        const option = { type: "string", multiple: true } as const;
        const { values } = parseArgs({
            args,
            options: {
                points: option,
                concurrency: option,
                days: option,
                models: option,
                "default-model": option,
                effort: option,
            },
        });
        if (!issuing && (values.days || values.models || values["default-model"] || values.effort)) {
            throw Error(labels.usage);
        }
        function single(values: string[]) {
            if (values.length !== 1 || !values[0]) {
                throw Error(labels.usage);
            }
            return values[0];
        }
        function integer(values: string[]) {
            const value = single(values);
            if (!/^[1-9][0-9]*$/.test(value)) {
                throw Error(labels.invalid_limits);
            }
            return Number(value);
        }
        return {
            ...(values.days && { days: integer(values.days) }),
            ...(values.models && {
                models: single(values.models)
                    .split(",")
                    .map((m) => m.trim()),
            }),
            ...(values["default-model"] && { defaultModel: single(values["default-model"]) }),
            ...(values.effort && { effort: single(values.effort) }),
            ...(values.points && { points: integer(values.points) }),
            ...(values.concurrency && { concurrency: integer(values.concurrency) }),
        };
    } catch {
        throw Error(labels.usage);
    }
}

function parseResolution(args: string[]): "waive" | object {
    if (args.length === 1 && args[0] === "--waive") {
        return "waive";
    }
    if (args.length !== 2 || args[0] !== "--usage" || !args[1]) {
        throw Error(labels.invalid_usage);
    }
    let value: unknown;
    try {
        value = JSON.parse(args[1]);
    } catch {
        throw Error(labels.invalid_usage);
    }
    if (!value || typeof value !== "object") {
        throw Error(labels.invalid_usage);
    }
    return value;
}

if (import.meta.main) {
    process.umask(0o077);
    const [cmd, name, ...extra] = process.argv.slice(2);
    if (!cmd || cmd === "plan") {
        console.log(JSON.stringify(plan));
    } else if (
        !["issue", "set", "status", "pending", "renew", "revoke", "rotate", "reconcile"].includes(cmd) ||
        (extra.length &&
            !["issue", "set", "renew", "reconcile"].includes(cmd) &&
            !(cmd === "rotate" && extra.length === 1 && extra[0] === "--trial"))
    ) {
        console.error(labels.usage);
        process.exitCode = 1;
    } else {
        const db = await openMonthly();
        try {
            if (cmd === "pending") {
                console.log(JSON.stringify(db.listPending(name), null, 2));
            } else if (!name) {
                throw Error(labels.usage);
            } else if (cmd === "reconcile") {
                const [request, ...args] = extra;
                if (!request) {
                    throw Error(labels.usage);
                }
                console.log(JSON.stringify(db.reconcile(name, request, parseResolution(args)), null, 2));
            } else {
                if (cmd === "issue" || cmd === "rotate") {
                    if (!process.stdout.isTTY) {
                        throw Error(labels.terminalOnly);
                    }
                    const trial = extra.at(-1) === "--trial";
                    const key =
                        cmd === "rotate"
                            ? db.rotate(name, trial)
                            : db.issue(name, extra[0] ?? "", {
                                  ...parseLimits(extra.slice(1, trial ? -1 : undefined), true),
                                  trial,
                              }).key;
                    console.log(trial ? labels.trial : labels.save);
                    console.log(key);
                } else if (cmd === "set") {
                    db.setLimits(name, parseLimits(extra));
                } else if (cmd === "renew") {
                    db.renew(name, parseLimits(extra));
                } else if (cmd === "revoke") {
                    db.revoke(name);
                }
                console.log(cmd === "revoke" ? labels.revoked : JSON.stringify(db.status(name), null, 2));
            }
        } catch (error) {
            console.error(error instanceof Error ? error.message : String(error));
            process.exitCode = 1;
        } finally {
            db.close();
        }
    }
}
