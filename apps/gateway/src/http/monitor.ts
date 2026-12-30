import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { monitorLabels } from "../locale/zh.ts";

export function createMonitor(
    directory: string,
    journal: {
        readonly write: (row: unknown) => void;
        readonly status: () => { readonly dropped: number; readonly lastFailureAt: number | undefined };
    },
) {
    const key = randomBytes(32).toString("hex");
    const auth = Buffer.from("Bearer " + key);
    const inFlight = new Map<string, unknown>();
    const history: { readonly id: string }[] = [];
    const html = readFileSync(new URL("./monitor.html", import.meta.url), "utf8").replace(
        "/*labels*/{}",
        JSON.stringify(monitorLabels),
    );
    const since = Date.now();
    mkdirSync(directory, { mode: 0o700, recursive: true });
    function report<T extends { readonly id: string }>(row: T) {
        history.unshift(row);
        if (history.length > 300) {
            history.pop();
        }
        journal.write(row);
    }
    function rejected(
        id: string,
        stage: "access" | "upgrade" | "frame",
        status: number,
        error: string,
        identity?: number | string | null,
        route = "/v1/responses",
    ) {
        const endpoint =
            route === "/mcp" ||
            /^\/v1\/(responses(\/compact)?|chat\/completions|messages|images\/generations|files|audio\/transcriptions|models|usage|capabilities|status)$/.test(
                route,
            )
                ? route
                : "unknown";
        report({
            id,
            stage,
            transport: stage === "access" ? "http" : "ws",
            endpoint,
            member: typeof identity === "number" ? identity : undefined,
            started: Date.now(),
            httpStatus: stage === "frame" ? undefined : status,
            outcome: String(status),
            error,
            usageState: "not_sent",
            ms: 0,
        });
    }
    function settlement(id: string, points: number | undefined) {
        const result = { billingPending: points === undefined, points };
        journal.write({ id, started: Date.now(), stage: "settlement", ...result });
        const index = history.findIndex((row) => row.id === id);
        const row = history[index];
        if (row) {
            history[index] = { ...row, ...result };
        }
    }
    function attach(url: string) {
        const page = new URL("/monitor", url);
        // The local launcher gives read-only access to metrics, never model access.
        const file = join(directory, "monitor.html");
        writeFileSync(
            file,
            '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><script>location.replace(' +
                JSON.stringify(page.href + "#" + key) +
                ")</script>",
            { mode: 0o600 },
        );
        console.log("ModelPort dashboard:", file);
    }
    function serve(
        req: IncomingMessage,
        res: ServerResponse,
        scheduling: {
            readonly running: number;
            readonly waiting: number;
            readonly limit: number;
            readonly capacity: number;
        },
    ) {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader(
            "Content-Security-Policy",
            "default-src 'none'; frame-ancestors 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'",
        );
        if (req.url === "/monitor") {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end(html);
            return;
        }
        const got = Buffer.from(req.headers.authorization ?? "");
        if (got.length !== auth.length || !timingSafeEqual(got, auth)) {
            res.writeHead(401);
            res.end();
            return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
            JSON.stringify({ since, active: [...inFlight.values()], history, scheduling, logging: journal.status() }),
        );
    }
    return { report, rejected, settlement, attach, serve, inFlight };
}
