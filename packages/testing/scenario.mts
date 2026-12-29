import type { TestContext } from "node:test";
import { test } from "node:test";
import { virtualClock } from "./clock.mts";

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
export { virtualClock };
