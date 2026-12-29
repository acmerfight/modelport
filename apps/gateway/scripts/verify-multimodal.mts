import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Item } from "../src/contracts/wire.mts";
import { sharedGateway } from "../src/shared.mts";

// Functional probes of the running local gateway. Use only generated fixtures.

const dir = "audit-results/multimodal";
const dest = process.argv.includes("--review") ? "audit-results/full-review" : "audit-results/media-v2";
mkdirSync(dest, { recursive: true });
const file = (name: string) => readFileSync(join(dir, name));
const { token, url } = await sharedGateway();
const model = "gpt-6.3-astra";
const wav = file("voice.wav").toString("base64"),
    mp4 = file("clip.mp4").toString("base64");
const data = (name: string) =>
    "data:image/" + (name.endsWith(".jpg") ? "jpeg" : "png") + ";base64," + file(name).toString("base64");
const image = (name: string) => ({ type: "input_image", image_url: data(name) });
const response = (prompt: string, ...parts: unknown[]) => ({
    model,
    reasoning: { effort: "low" },
    input: [{ role: "user", content: [{ type: "input_text", text: prompt }, ...parts] }],
});
const chat = (prompt: string, ...parts: unknown[]) => ({
    model,
    reasoning_effort: "low",
    messages: [{ role: "user", content: [{ type: "text", text: prompt }, ...parts] }],
});
const picture = (name: string) => ({ type: "image_url", image_url: { url: data(name) } });
const card = "Output only the printed code, color and shape, in uppercase English separated by spaces.";
const readout = "KX-572 BLUE TRIANGLE";
const transcript = JSON.parse(file("transcript.json").toString());
const rows: { passed: boolean }[] = [];
async function probe(name: string, path: string, body: unknown, expected: number | string, base = url) {
    const t = Date.now();
    const multi = body instanceof FormData;
    const r = await fetch(base + path, {
        method: "POST",
        headers: { authorization: "Bearer " + token, ...(multi ? {} : { "content-type": "application/json" }) },
        body: multi ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(180000),
    });
    const v = await r.json();
    const answer =
        v.choices?.[0]?.message?.content ??
        v.output
            ?.flatMap((x: Item) => x.content ?? [])
            .map((x: { text?: string }) => x.text)
            .join("") ??
        v.content?.map((x: { text?: string }) => x.text).join("") ??
        v.text ??
        "";
    if (name === "Images API" && r.ok) {
        const png = Buffer.from(v.data[0].b64_json, "base64");
        if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
            throw Error("missing image");
        }
        writeFileSync(join(dest, "pear.png"), png);
    }
    const clean = answer
        .trim()
        .toUpperCase()
        .replace(/[,;|*\s]+/g, " ");
    const row = {
        name,
        port: new URL(base).port,
        path,
        status: r.status,
        ms: Date.now() - t,
        frames: r.headers.get("x-local-media-frames"),
        segments: r.headers.get("x-local-media-segments"),
        imageTokens: r.headers.get("x-local-image-tokens"),
        model: v.model,
        code: v.error?.code ?? v.error?.type,
        answer: answer.slice(0, 180),
        expected,
        passed: typeof expected === "number" ? r.status === expected : r.ok && clean === expected,
    };
    console.log(JSON.stringify(row).slice(0, 310));
    rows.push(row);
    writeFileSync(join(dest, "api.json"), JSON.stringify(rows, null, 2) + "\n");
}
await probe("Images API", "/images/generations", { model, prompt: "One green pear on a white table." }, 200);
const form = new FormData();
form.append("model", "whisper-1");
form.append("file", new Blob([file("voice.wav")], { type: "audio/wav" }), "voice.wav");
await probe(
    "Audio API",
    "/audio/transcriptions",
    form,
    "THE HIDDEN PASSWORD IS SILVER MOUNTAIN. THE TRAIN LEAVES AT 7.",
);
await probe(
    "WAV Chat",
    "/chat/completions",
    chat("Give only the two password words then the departure hour as a digit, separated by spaces.", {
        type: "input_audio",
        input_audio: { data: wav, format: "wav" },
    }),
    "SILVER MOUNTAIN 7",
);
await probe(
    "WAV Responses",
    "/responses",
    response("Give only the two password words then the departure hour as a digit, separated by spaces.", {
        type: "input_audio",
        input_audio: { data: wav, format: "wav" },
    }),
    "SILVER MOUNTAIN 7",
);
await probe(
    "MP4 Responses",
    "/responses",
    response(
        "Give only the three distinct printed codes in time order, then both password words and the departure hour as a digit, separated by spaces.",
        { type: "input_video", video_url: "data:video/mp4;base64," + mp4 },
    ),
    "PN-284 TM-639 JV-417 SILVER MOUNTAIN 7",
);
await probe(
    "MP4 Chat",
    "/chat/completions",
    chat(
        "Give only the three distinct printed codes in time order, then both password words and the departure hour as a digit, separated by spaces.",
        { type: "video_url", video_url: { url: "data:video/mp4;base64," + mp4 } },
    ),
    "PN-284 TM-639 JV-417 SILVER MOUNTAIN 7",
);
await probe(
    "MP4 file",
    "/responses",
    response(
        "Give only the three distinct printed codes in time order, then both password words and the departure hour as a digit, separated by spaces.",
        {
            type: "input_file",
            filename: "clip.mp4",
            file_data: "data:video/mp4;base64," + mp4,
        },
    ),
    "PN-284 TM-639 JV-417 SILVER MOUNTAIN 7",
);
await probe("PNG Responses", "/responses", response(card, image("card.png")), readout);
await probe("PNG Chat", "/chat/completions", chat(card, picture("card.png")), readout);
await probe(
    "PNG Messages",
    "/messages",
    {
        model,
        output_config: { effort: "low" },
        max_tokens: 200,
        messages: [
            {
                role: "user",
                content: [
                    {
                        type: "image",
                        source: { type: "base64", media_type: "image/png", data: file("card.png").toString("base64") },
                    },
                    { type: "text", text: card },
                ],
            },
        ],
    },
    readout,
);
await probe(
    "JPEG + PNG reverse order via link",
    "/chat/completions",
    chat(
        "Give only the two printed codes in attachment order separated by one space.",
        picture("second.jpg"),
        picture("card.png"),
    ),
    "RB-381 KX-572",
    "http://127.0.0.1:18742/v1",
);
await probe(
    "Video frames",
    "/responses",
    response(
        "These are three video samples in chronological order. Give only each printed code, color and shape in uppercase English, separated by spaces.",
        ...["frame-1.png", "frame-3.png", "frame-5.png"].map(image),
    ),
    "PN-284 GREEN CIRCLE TM-639 BLUE SQUARE JV-417 RED TRIANGLE",
);
await probe(
    "Audio transcript",
    "/responses",
    response(
        "Based on the transcript, give only the two password words then the departure hour as one digit separated by spaces. Transcript: " +
            transcript["voice.wav"],
    ),
    "SILVER MOUNTAIN 7",
);
await probe(
    "Audio plus frames",
    "/chat/completions",
    chat(
        "In the supplied clip frames, what is the middle printed code? Return only this code, the two password words and departure hour as a digit with spaces. Transcript: " +
            transcript["clip-audio.wav"],
        ...["frame-1.png", "frame-3.png", "frame-5.png"].map(picture),
    ),
    "TM-639 SILVER MOUNTAIN 7",
);
await probe(
    "Generated PNG round trip",
    "/responses",
    response(
        "Identify the animal and the fruit. Reply in English with only the two singular nouns, animal first, separated by a space.",
        image("generated.png"),
    ),
    "RABBIT ORANGE",
);
if (rows.some((r) => !r.passed)) {
    process.exitCode = 1;
}
