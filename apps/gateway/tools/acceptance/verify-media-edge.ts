import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { sharedGateway } from "../../src/cli/shared.ts";
import { mediaPrompt } from "../../src/locale/zh.ts";
import { replies } from "../support/responses.ts";

const g = await sharedGateway(),
    url = "http://127.0.0.1:18742/v1",
    rows: unknown[] = [];
async function op(name: string, path: string, body: unknown, expect: number, method = "POST") {
    const multi = body instanceof FormData;
    const r = await fetch(url + path, {
        signal: AbortSignal.timeout(180000),
        method,
        headers: { authorization: "Bearer " + g.token, ...(multi ? {} : { "content-type": "application/json" }) },
        body: multi ? body : JSON.stringify(body),
    });
    const v = replies.generation.parse(await r.json());
    const row = {
        name,
        http: r.status,
        code: v.error?.code,
        text:
            typeof v.text === "string"
                ? v.text
                : v.output
                      ?.flatMap((x) => x.content ?? [])
                      .map((x) => x.text)
                      .join(""),
        frames: r.headers.get("x-local-media-frames"),
    };
    console.log(row);
    rows.push(row);
    writeFileSync(
        process.argv.includes("--review") ? "audit-results/full-review/edge.json" : "audit-results/media-v2/edge.json",
        JSON.stringify(rows, null, 2),
    );
    assert.equal(r.status, expect);
    return v;
}
function form(filename: string, mime: string) {
    const data = new FormData();
    data.append("model", "whisper-1");
    data.append("file", new Blob([readFileSync(filename)], { type: mime }), filename.split("/").at(-1));
    return data;
}
const cn = "audit-results/media-v2/chinese.mp3";
await op("cn", "/audio/transcriptions", form(cn, "audio/mpeg"), 200);
const raw = readFileSync(cn).toString("base64");
const q = (parts: unknown[]) => ({
    model: "gpt-6.3-astra",
    reasoning: { effort: "low" },
    input: [{ role: "user", content: parts }],
});
await op(
    "cn QA",
    "/responses",
    q([
        { type: "input_text", text: mediaPrompt },
        { type: "input_audio", input_audio: { data: raw, format: "mp3" } },
    ]),
    200,
);
const { id } = await op("silent MP4", "/files", form("audit-results/media-v2/silent.mp4", "video/mp4"), 200);
const clip = q([
    { type: "input_file", file_id: id },
    {
        type: "input_text",
        text: "Give just the three distinct codes separated by spaces in chronological order.",
    },
]);
await op("frames without sound", "/responses", clip, 200);
await op("delete", "/files/" + id, undefined, 200, "DELETE");
await op("deleted file", "/responses", clip, 404);
const size = 121 * 16000 * 2;
const wav = Buffer.alloc(size + 44);
wav.write("RIFF");
wav.write("WAVEfmt ", 8);
wav.write("data", 36);
for (const [offset, n] of [
    [4, size + 36],
    [16, 16],
    [24, 16000],
    [28, 32000],
    [40, size],
] as const) {
    wav.writeUInt32LE(n, offset);
}
for (const [offset, n] of [
    [20, 1],
    [22, 1],
    [32, 2],
    [34, 16],
] as const) {
    wav.writeUInt16LE(n, offset);
}
const long = new FormData();
long.append("file", new Blob([wav], { type: "audio/wav" }), "over.wav");
await op("121 s", "/files", long, 422);
await op("fake WAV", "/files", form("audit-results/multimodal/card.png", "audio/wav"), 422);
await op("remote", "/responses", q([{ type: "input_video", video_url: "https://example.invalid/x.mp4" }]), 415);
