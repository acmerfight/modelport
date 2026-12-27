import type { TestContext } from "node:test";
import { test } from "node:test";
import type { Upstream } from "../../src/contracts/wire.mts";
import { virtualClock } from "./clock.mts";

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

export function scenario(
    title: string,
    run: (t: TestContext, clock: ReturnType<typeof virtualClock>) => Promise<void> | void,
) {
    if (!/^Given .+, When .+, Then .+/.test(title)) {
        throw Error("Expected a Given, When, Then scenario");
    }
    test(title, { concurrency: false }, async (t) => {
        const clock = virtualClock();
        try {
            await run(t, clock);
        } finally {
            t.after(() => clock.uninstall());
        }
    });
}

export type { TestContext };
