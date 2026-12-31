import assert from "node:assert/strict";
import type { Upstream } from "../../src/contracts/wire.ts";

export { scenario, type TestContext } from "@modelport/testing";

export function required<T>(value: T | null | undefined): T {
    if (value == null) {
        throw Error("Expected fixture value");
    }
    return value;
}
export function lastText(body: Upstream["body"]) {
    const parts = required(body.input.at(-1)).content;
    if (!Array.isArray(parts)) {
        throw Error("Expected text content");
    }
    return required(parts[0]?.text);
}

export async function deliverTurn(base: string, web: string, body: object, signal: AbortSignal) {
    const attempt = crypto.randomUUID();
    const headers = { authorization: "Bearer " + web, "x-modelport-attempt": attempt };
    const reply = await fetch(base + "/internal/delivery", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "Idempotency-Key": attempt },
        body: JSON.stringify(body),
        signal,
    });
    if (reply.ok) {
        await reply.clone().arrayBuffer();
        const receipt = await fetch(base + "/internal/delivery", { method: "PUT", headers, signal });
        assert.equal(receipt.status, 204);
    }
    return reply;
}
