import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { portOf } from "../../src/contracts/network.ts";
import type { TestContext } from "./scenario.ts";

export const testManagementKey = "mp-admin-" + "e".repeat(64);
export async function accessPeer(t: TestContext) {
    const suspended = new Set<number>();
    const delayed = Promise.withResolvers<void>();
    const state = {
        save: true,
        images: new Map<string, string>(),
        available: true,
        suspended,
        stall: false,
        waiting: delayed.promise,
    };
    const server = createServer(async (req, res) => {
        let raw = "";
        for await (const part of req) {
            raw += part;
        }
        if (req.url === "/api/internal/image") {
            const proof = createHmac("sha256", testManagementKey)
                .update("modelport:image:v1\n" + raw)
                .digest("base64");
            const { attempt, output } = JSON.parse(raw);
            if (!state.save || req.headers.authorization !== "Bearer " + proof) {
                res.writeHead(403).end();
                return;
            }
            state.images.set(attempt, output[0].result);
            res.writeHead(204).end();
            return;
        }
        const { id, digest } = JSON.parse(raw);
        const proof = createHmac("sha256", testManagementKey)
            .update("modelport:member-access:v1\n" + id + "\n" + digest)
            .digest("base64");
        if (
            req.method !== "POST" ||
            req.url !== "/api/internal/member-access" ||
            req.headers.authorization !== "Bearer " + proof
        ) {
            res.writeHead(401).end();
            return;
        }
        if (state.stall) {
            delayed.resolve();
            return;
        }
        res.writeHead(!state.available ? 503 : suspended.has(id) ? 403 : 204).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    return { state, options: { managementKey: testManagementKey, webOrigin: "http://127.0.0.1:" + portOf(server) } };
}
