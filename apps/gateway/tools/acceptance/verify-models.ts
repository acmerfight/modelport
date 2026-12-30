import { randomBytes } from "node:crypto";
import { sharedGateway } from "../../src/cli/shared.ts";
import { events } from "../../src/contracts/events.ts";
import { newToken, startGateway } from "../../src/main.ts";
import { replies } from "../support/responses.ts";

const live = process.argv.includes("--shared") ? await sharedGateway() : null;
const token = live?.token ?? newToken();
const gateway = live ?? (await startGateway({ token }));
const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
try {
    const { data } = replies.models.parse(
        await (await fetch(gateway.url + "/models", { signal: AbortSignal.timeout(10000), headers })).json(),
    );
    if (!data.length || new Set(data.map((x: { id: string }) => x.id)).size !== data.length) {
        throw Error("Invalid model catalog");
    }
    for (const { id } of data) {
        const expected = "ok-" + randomBytes(3).toString("hex");
        const res = await fetch(gateway.url + "/responses", {
            signal: AbortSignal.timeout(180000),
            method: "POST",
            headers,
            body: JSON.stringify({
                model: id,
                ...(process.argv.includes("--low") ? { reasoning: { effort: "low" } } : {}),
                input: "Respond with exactly " + expected + " and nothing else.",
                stream: true,
            }),
        });
        let text = "",
            actual: string | undefined;
        if (res.ok) {
            for await (const e of events(res.body)) {
                if (e.type === "response.output_text.delta") {
                    text += e.delta;
                }
                if (e.type === "response.completed") {
                    actual = e.response?.model;
                }
            }
        }
        const pass = actual === id && text.trim() === expected;
        console.log(pass ? "PASS" : "CHECK", id, res.status, actual, "exact", text.trim() === expected);
        if (!pass) {
            process.exitCode = 1;
        }
    }
} finally {
    if ("close" in gateway) {
        gateway.close();
    }
}
