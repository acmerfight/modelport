import { test } from "node:test";
import { virtualClock } from "./clock.mjs";

export function scenario(title, run) {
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
