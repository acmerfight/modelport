import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";

export function createMonitor(directory: string) {
    const key = randomBytes(32).toString("hex");
    const auth = Buffer.from("Bearer " + key);
    const inFlight = new Map<string, unknown>();
    const history: unknown[] = [];
    const log = join(directory, "requests.jsonl");
    const html = readFileSync(new URL("./monitor.html", import.meta.url));
    const since = Date.now();
    mkdirSync(directory, { mode: 0o700, recursive: true });
    function report(row: unknown) {
        history.unshift(row);
        if (history.length > 300) {
            history.pop();
        }
        try {
            if ((statSync(log, { throwIfNoEntry: false })?.size ?? 0) > 5 * 1024 * 1024) {
                renameSync(log, log + ".1");
            }
            appendFileSync(log, JSON.stringify(row) + "\n", { mode: 0o600 });
        } catch {
            console.error("Failed writing local metrics");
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
    function serve(req: IncomingMessage, res: ServerResponse) {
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
        res.end(JSON.stringify({ since, active: [...inFlight.values()], history }));
    }
    return { report, attach, serve, inFlight };
}
