import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Session } from "../../src/provider/session.ts";

const session = new Session({ transport: "ws" });
const marker = randomBytes(6).toString("hex");
try {
    const first = await session.send("Remember the anchor " + marker + ". Reply with just that anchor.");
    assert.equal(first.text.trim(), marker);
    const before = session.historySize;
    let dropped = false;
    await assert.rejects(
        session.send("List the numbers 1 through 100 on separate lines.", {
            onText(chunk) {
                if (!dropped && chunk) {
                    dropped = true;
                    session.disconnect();
                }
            },
        }),
        /WebSocket disconnected by client/,
    );
    assert.ok(dropped);
    assert.equal(session.connections, 1);
    assert.equal(session.historySize, before);
    const after = await session.send("Reply with the exact original anchor only.");
    assert.equal(after.text.trim(), marker);
    assert.equal(session.connections, 2);
    console.log("PASS dropped after first delta, no automatic replay, recovered original anchor on a new connection");
} finally {
    session.disconnect();
}
