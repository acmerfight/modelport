import type { Server } from "node:net";

// Node accepts handshake headers in the second argument, unlike the browser constructor.
export function openSocket(url: string, options: { headers: Record<string, string> }): WebSocket {
    return Reflect.construct(WebSocket, [url, options]);
}

export function portOf(server: Server) {
    const address = server.address();
    if (!address || typeof address === "string") {
        throw Error("Missing TCP listener");
    }
    return address.port;
}
