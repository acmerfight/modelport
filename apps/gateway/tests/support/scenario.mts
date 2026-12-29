import type { Upstream } from "../../src/contracts/wire.mts";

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
