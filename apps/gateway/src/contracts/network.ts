import type { Server } from "node:net";
import { GatewayError } from "./error.ts";

// Node accepts handshake headers in the second argument, unlike the browser constructor.
export function openSocket(url: string, options: { readonly headers: Readonly<Record<string, string>> }): WebSocket {
    return Reflect.construct(WebSocket, [url, options]);
}

export function portOf(server: Server) {
    const address = server.address();
    if (!address || typeof address === "string") {
        throw new GatewayError("listener_missing", "Missing TCP listener");
    }
    return address.port;
}
