import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { microPoints } from "../../src/domain/pricing.ts";
import type { Report } from "../../src/http/types.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { currentAccount, post } from "../../src/provider/direct.ts";
import { loadModels } from "../../src/provider/models.ts";
import { openMonthly } from "../../src/service/monthly.ts";
import { expectValue } from "../support/acceptance.ts";

// Two client processes, independent workspaces, one gateway and two disposable ledgers.

process.umask(0o077);
const model = "gpt-6.3-astra";
const spec = (await loadModels()).find((x) => x.id === model);
if (!spec) {
    throw Error("Requested model is unavailable");
}
const clients = ["opencode", "vscode", "openclaw"];
const selected = process.argv.slice(2);
if (selected.some((client) => !clients.includes(client))) {
    throw Error("Choose an acceptance client: " + clients.join(", "));
}
for (const client of selected) {
    const monthly = await openMonthly(":memory:");
    const reports: Report[] = [];
    const gw = await startGateway({
        token: newToken(),
        models: [{ ...spec, effort: "low" }],
        monthly,
        expectedAccount: currentAccount(),
        report: (r) => reports.push(r),
        send(req, ...args) {
            if (req.body.model !== model || req.body.reasoning?.effort !== "low") {
                throw Error("model mismatch");
            }
            return post(req, ...args);
        },
    });
    const lifetime = new AbortController();
    const limit = AbortSignal.any([lifetime.signal, AbortSignal.timeout(1200000)]);
    const workers = ["A", "B"].map((name) => {
        const member = monthly.issue(name, name + "@example.test");
        const tag = "REF-" + randomBytes(6).toString("hex");
        const p = fork(new URL("../acceptance/agent-acceptance.ts", import.meta.url), [client, "peer"], {
            silent: true,
        });
        p.stdout?.on("data", (chunk) => console.log(client, name, String(chunk).trim().slice(0, 140)));
        p.stderr?.on("data", (chunk) => {
            if (!String(chunk).includes("ExperimentalWarning")) {
                console.log(
                    client,
                    name,
                    String(chunk)
                        .replace(/sk-[a-zA-Z0-9-]+/g, "***")
                        .slice(0, 180),
                );
            }
        });
        p.send({ url: gw.url, key: member.key, tag });
        return {
            p,
            member,
            ready: once(p, "message", { signal: AbortSignal.any([limit, AbortSignal.timeout(120000)]) }),
        };
    });
    try {
        const ready = await Promise.all(workers.map((x) => x.ready));
        if (!ready.every((x) => x[0].ready)) {
            throw Error("not ready");
        }
        for (const x of workers) {
            x.p.send({ start: true });
        }
        const responses = await Promise.all(
            workers.map((x) => once(x.p, "message", { signal: limit }).then((x) => x[0])),
        );
        const accounts = workers.map(({ member }, i) => {
            const r = reports.filter((x) => x.member === member.id);
            const info = monthly.info(member.id);
            return {
                ...responses[i],
                count: r.length,
                points: info.used_points,
                pending: info.pending,
                verified:
                    info.pending === 0 &&
                    info.used_points > 0 &&
                    Math.round(info.used_points * 1e6) ===
                        r.reduce((s, x) => s + expectValue(microPoints(expectValue(x.model), x.usage)), 0),
            };
        });
        const distinct = reports.every((a) => reports.every((b) => a.member === b.member || a.session !== b.session));
        const overlap = reports.some((a) =>
            reports.some((b) => a.member !== b.member && a.started < b.started + b.ms && b.started < a.started + a.ms),
        );
        const result = {
            client,
            accounts,
            distinct,
            overlap,
            valid: reports.every((r) => r.effort === "low" && r.outcome === "completed"),
        };
        console.log("SUMMARY", JSON.stringify(result));
        writeFileSync(
            join(process.env["ACCEPTANCE_ROOT"] || ".local/four", client + ".concurrent.json"),
            JSON.stringify(result, null, 2),
        );
        await Promise.all(
            workers.map(({ p }) =>
                p.exitCode === null && p.signalCode === null ? once(p, "exit", { signal: limit }) : undefined,
            ),
        );
    } finally {
        lifetime.abort();
        gw.close();
        monthly.close();
        for (const w of workers) {
            if (w.p.exitCode == null) {
                w.p.kill();
            }
        }
    }
}
