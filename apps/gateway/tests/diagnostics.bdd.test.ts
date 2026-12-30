import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { localRequire } from "../src/config/dependencies.ts";
import { createMonitor } from "../src/http/monitor.ts";
import { newToken, startGateway } from "../src/main.ts";
import { openMonthly } from "../src/service/monthly.ts";
import { requestJournal } from "../src/storage/diagnostics.ts";
import { replies } from "../tools/support/responses.ts";
import { required, scenario } from "./support/scenario.ts";

scenario(
    "Given a private monitor, When requests fail or the journal rotates, Then operators can trace IDs safely and logging failures leave service available",
    async (t, clock) => {
        const dir = mkdtempSync(join(tmpdir(), "monitor-"));
        const file = join(dir, "requests.jsonl");
        const db = await openMonthly(":memory:");
        const model = "gpt-6.3-astra";
        const { key } = db.issue("subscriber", "subscriber@example.test");
        const gw = await startGateway({
            monitor: createMonitor(dir, requestJournal(dir)),
            token: newToken(),
            sockets: true,
            monthly: db,
            models: [{ id: model, lite: true }],
            async *send() {
                clock.tick(45);
                yield {
                    type: "response.completed",
                    response: {
                        id: "resp_1",
                        status: "completed",
                        output: [],
                        usage: {
                            input_tokens: 10,
                            output_tokens: 2,
                            total_tokens: 12,
                            input_tokens_details: { cached_tokens: 5 },
                        },
                    },
                };
            },
        });
        t.after(() => {
            gw.close();
            db.close();
            rmSync(dir, { recursive: true, force: true });
        });
        const marker = "private-marker";
        const call = () =>
            fetch(gw.url + "/responses", {
                method: "POST",
                headers: { connection: "close", authorization: "Bearer " + key, "user-agent": marker },
                body: JSON.stringify({ model, input: marker, prompt_cache_key: marker }),
            });
        const dashboard = new URL("/monitor/data", gw.url);
        const token = required(readFileSync(join(dir, "monitor.html"), "utf8").match(/#([0-9a-f]{64})/)?.[1]);
        const data = async () =>
            replies.dashboard.parse(
                await (
                    await fetch(dashboard, { headers: { connection: "close", authorization: "Bearer " + token } })
                ).json(),
            );
        assert.equal((await fetch(dashboard, { headers: { connection: "close" } })).status, 401);
        const denied = await fetch(gw.url + "/" + marker + "?q=" + marker, {
            headers: { connection: "close", authorization: "Bearer " + marker },
        });
        assert.equal(denied.status, 401);
        const WS: typeof WebSocket = localRequire("ws");
        const socket = new WS(gw.url.replace("http:", "ws:") + "/responses", {
            headers: { authorization: "Bearer " + marker },
        });
        const upgrade = await new Promise<string>((resolve, reject) => {
            socket.once("error", reject);
            socket.once("unexpected-response", (_, r) => {
                r.resume();
                resolve(String(r.headers["x-request-id"]));
            });
        });
        const view = await data();
        assert.equal(view.history[1]?.id, denied.headers.get("x-request-id"));
        assert.match(upgrade, /^[0-9a-f]{24}$/);
        assert.equal(view.history[0].id, upgrade);
        assert.equal(view.history[0].transport, "ws");
        assert.equal(view.scheduling.limit, 6);
        const ws = new WS(gw.url.replace("http:", "ws:") + "/responses", {
            headers: { authorization: "Bearer " + key },
        });
        t.after(() => ws.terminate());
        await once(ws, "open");
        ws.send(marker);
        const [message] = await once(ws, "message");
        const frame = (await data()).history[0];
        assert.equal(frame.id, JSON.parse(message.toString()).headers["x-request-id"]);
        assert.equal(frame.error, "invalid_json");
        assert.equal(frame.stage, "frame");
        const bytes = 5 * 1024 * 1024;
        writeFileSync(file, " ".repeat(bytes - 1));
        const response = await call();
        assert.equal(response.status, 200);
        assert.equal(statSync(file + ".1").size, bytes - 1);
        const row = JSON.parse(readFileSync(file, "utf8"));
        assert.equal(row.id, response.headers.get("x-request-id"));
        assert.equal(row.httpStatus, 200);
        assert.equal(row.upstreamMs, 45);
        assert.equal(row.queueMs, 0);
        assert.equal(row.usage.cached, 5);
        assert.equal(row.points, 0.0122);
        rmSync(file);
        mkdirSync(file);
        assert.equal((await call()).status, 200);
        const snapshot = await data();
        assert.equal(snapshot.logging.dropped, 1);
        assert.equal(snapshot.history[0].outcome, "completed");
        for (const secret of [key, marker, token]) {
            assert.ok(!JSON.stringify(snapshot).includes(secret));
            assert.ok(!JSON.stringify(row).includes(secret));
        }
    },
);
