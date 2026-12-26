import { randomBytes } from "node:crypto";
import { events } from "../src/direct.mjs";
import { newToken, startGateway } from "../src/gateway.mjs";
import { sharedGateway } from "../src/shared.mjs";

const live = process.argv.includes("--shared") ? await sharedGateway() : null;
const token = live?.token ?? newToken();
const gateway = live ?? (await startGateway({ token }));
const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
try {
    const { data } = await (await fetch(gateway.url + "/models", { headers })).json();
    if (!data.length || new Set(data.map((x) => x.id)).size !== data.length) {
        throw Error("Invalid model catalog");
    }
    for (const { id } of data) {
        const expected = "ok-" + randomBytes(3).toString("hex");
        const res = await fetch(gateway.url + "/responses", {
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
            actual;
        if (res.ok) {
            for await (const e of events(res.body)) {
                if (e.type === "response.output_text.delta") {
                    text += e.delta;
                }
                if (e.type === "response.completed") {
                    actual = e.response.model;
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
    gateway.close?.();
}
