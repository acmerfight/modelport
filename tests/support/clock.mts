import { install } from "@sinonjs/fake-timers";

export function virtualClock() {
    return install({
        now: Date.UTC(2026, 0, 31, 4),
        shouldAdvanceTime: false,
        toFake: [
            "Date",
            "setTimeout",
            "clearTimeout",
            "setInterval",
            "clearInterval",
            "setImmediate",
            "clearImmediate",
            "performance",
            "hrtime",
        ],
    });
}
