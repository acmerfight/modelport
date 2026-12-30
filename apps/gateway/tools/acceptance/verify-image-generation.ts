import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sharedGateway } from "../../src/cli/shared.ts";
import { replies } from "../support/responses.ts";

// Live /responses protocol probe. Only save a real image_generation_call result.

const dir = "audit-results/multimodal";
mkdirSync(dir, { recursive: true });
const { token, url } = await sharedGateway();
const prompt =
    "Use the image generation tool to generate one square image. A small white ceramic rabbit figurine beside a single bright orange on a matte teal background, gentle side lighting and long shadows, minimalist studio product photo, no text.";
const model = "gpt-6.3-astra";
const native = process.argv.includes("--native");
const streaming = process.argv.includes("--stream");
const suffix = streaming ? "-stream" : native ? "-native" : "";
const root = streaming ? "http://127.0.0.1:18742/v1" : url;
const t = Date.now();
const r = await fetch(root + "/responses", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({
        model,
        reasoning: { effort: "low" },
        input: native
            ? [
                  { type: "additional_tools", role: "developer", tools: [] },
                  { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] },
              ]
            : prompt,
        tools: [{ type: "image_generation" }],
        tool_choice: { type: "image_generation" },
        stream: streaming,
    }),
    signal: AbortSignal.timeout(300000),
});
let body: ReturnType<typeof replies.generation.parse> | undefined;
const events = [];
let done = false;
if (streaming && r.ok) {
    const text = await r.text();
    for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith("data: ")) {
            continue;
        }
        if (line === "data: [DONE]") {
            done = true;
            continue;
        }
        const e = JSON.parse(line.slice(6));
        events.push(e.type);
        if (e.type === "response.completed") {
            body = replies.generation.parse(e.response);
        }
        if (e.type === "error") {
            throw Error("SSE error: " + e.code);
        }
    }
    if (!done || !body || !events.includes("response.output_item.done")) {
        throw Error("Incomplete event stream");
    }
} else {
    body = replies.generation.parse(await r.json());
}
if (!body) {
    throw Error("Missing body");
}
const items = body.output;
const img = items.find((x) => x.type === "image_generation_call" && x.result);
const record: { bytes?: number; file?: string; [key: string]: unknown } = {
    native,
    streaming,
    ...(streaming ? { events: [...new Set(events)], done } : {}),
    prompt,
    model,
    returned: body.model,
    ms: Date.now() - t,
    http: r.status,
    status: body.status,
    error: body.error?.code,
    param: body.error?.param,
    items: items.map((x) => x.type),
    usage: body.usage,
};
if (img?.result) {
    const buf = Buffer.from(img.result, "base64");
    const ext =
        buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
            ? "png"
            : buf[0] === 255 && buf[1] === 216
              ? "jpg"
              : buf.toString("ascii", 8, 12) === "WEBP"
                ? "webp"
                : null;
    if (ext) {
        record.bytes = buf.length;
        record.file = (native ? "native" : "generated" + suffix) + "." + ext;
        writeFileSync(join(dir, record.file), buf);
    }
}
console.log(JSON.stringify(record).slice(0, 660));
writeFileSync(join(dir, "generation" + suffix + ".json"), JSON.stringify(record, null, 2));
if (!record.file) {
    process.exitCode = 1;
}
