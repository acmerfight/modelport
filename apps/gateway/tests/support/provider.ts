import assert from "node:assert/strict";
import { once } from "node:events";
import type { IncomingHttpHeaders } from "node:http";
import { createServer } from "node:http";
import { zstdDecompressSync } from "node:zlib";
import { localRequire as require } from "../../src/config/dependencies.ts";
import { openSocket, portOf } from "../../src/contracts/network.ts";
import type { Item, ProviderEvent } from "../../src/contracts/wire.ts";
import type { Provider } from "../../src/provider/direct.ts";
import type { TestContext } from "./scenario.ts";

type Frame = {
    readonly input: Item[];
    readonly previous_response_id?: string;
    readonly type?: string;
    readonly client_metadata: { thread_id: string; turn_id: string };
};

const { WebSocketServer }: typeof import("ws") = require("ws");
export async function providerPeer(
    t: TestContext,
    {
        respond,
    }: {
        readonly respond: (
            request: Frame,
            index: number,
            headers: IncomingHttpHeaders,
        ) => { events: ProviderEvent[]; disconnect?: boolean };
    },
) {
    const requests: Frame[] = [],
        frames: Frame[] = [];
    const server = createServer(async (req, res) => {
        const bytes = [];
        for await (const part of req) {
            bytes.push(part);
        }
        const body = JSON.parse(zstdDecompressSync(Buffer.concat(bytes)).toString());
        requests.push(body);
        const { events } = respond(body, requests.length, req.headers);
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const e of events) {
            for (const byte of Buffer.from("data: " + JSON.stringify(e) + "\r\n\r\n")) {
                res.write(Uint8Array.of(byte));
            }
        }
        res.end();
    });
    const sockets = new WebSocketServer({ noServer: true });
    server.on("upgrade", (req, socket, head) => {
        sockets.handleUpgrade(req, socket, head, (ws) => {
            ws.on("message", (data) => {
                const frame = JSON.parse(data.toString());
                frames.push(frame);
                const result = respond(frame, frames.length, req.headers);
                for (const event of result.events) {
                    ws.send(JSON.stringify(event));
                }
                if (result.disconnect) {
                    ws.close();
                }
            });
        });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
        for (const socket of sockets.clients) {
            socket.terminate();
        }
        sockets.close();
        server.close();
        server.closeAllConnections();
    });
    const host = "127.0.0.1:" + portOf(server);
    const provider: Provider = {
        http(url, options) {
            assert.equal(url, "https://chatgpt.com/backend-api/codex/responses");
            assert.equal(options.redirect, "error");
            assert.match(options.headers["authorization"] ?? "", /^Bearer (dummy|fake)$/);
            return fetch("http://" + host, options);
        },
        socket(url, options) {
            assert.equal(url, "wss://chatgpt.com/backend-api/codex/responses");
            assert.match(options.headers["authorization"] ?? "", /^Bearer (dummy|fake)$/);
            return openSocket("ws://" + host, options);
        },
    };
    return { provider, requests, frames };
}
