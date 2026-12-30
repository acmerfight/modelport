import assert from "node:assert/strict";
import { newToken, startGateway } from "../../src/main.ts";
import { replies } from "../support/responses.ts";

// Use the real isolated decoder with PyAV and NumPy, an empty model cache and
// no upstream. A missing transcription engine must not incriminate the file.
function silentWav(seconds: number) {
    const size = seconds * 32000;
    const data = Buffer.alloc(44 + size);
    data.write("RIFF");
    data.writeUInt32LE(36 + size, 4);
    data.write("WAVEfmt ", 8);
    data.writeUInt32LE(16, 16);
    data.writeUInt16LE(1, 20);
    data.writeUInt16LE(1, 22);
    data.writeUInt32LE(16000, 24);
    data.writeUInt32LE(32000, 28);
    data.writeUInt16LE(2, 32);
    data.writeUInt16LE(16, 34);
    data.write("data", 36);
    data.writeUInt32LE(size, 40);
    return data;
}
const token = newToken();
const gateway = await startGateway({ token, models: [{ id: "gpt-6.3-astra", lite: true, effort: "low" }] });
try {
    for (const [bytes, status, code] of [
        [Buffer.from("invalid"), 422, "invalid_media"],
        [silentWav(122), 422, "media_too_long"],
        [silentWav(1), 503, "transcriber_unavailable"],
    ] as const) {
        const body = new FormData();
        body.append("model", "whisper-1");
        body.append("file", new Blob([bytes], { type: "audio/wav" }), "sample.wav");
        const result = await fetch(gateway.url + "/audio/transcriptions", {
            method: "POST",
            headers: { authorization: "Bearer " + token },
            body,
            signal: AbortSignal.timeout(100000),
        });
        const { error } = replies.failure.parse(await result.json());
        console.log(result.status, error.code);
        assert.deepEqual([result.status, error.code], [status, code]);
    }
} finally {
    await gateway.close();
}
