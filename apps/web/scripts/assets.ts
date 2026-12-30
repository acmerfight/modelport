import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const model = ".local/voice";
const output = "dist/voice";
const revision = "5332fcc35e32a33b86612b9a57a89be7906102b1";
const manifest = {
    "config.json": "2b2e4e519084e0ea028b19b153f95202735a971870d6844aa26e559edd292e94",
    "generation_config.json": "68ac791fcb4999461a313472125042934656240ba1cba7d1c2627fcbb19ac24c",
    "preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
    "tokenizer.json": "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
    "tokenizer_config.json": "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
    "onnx/encoder_model_quantized.onnx": "fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e",
    "onnx/decoder_model_merged_quantized.onnx": "6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0",
};
const download = process.argv.includes("--download");
if (download) {
    mkdirSync(join(model, "onnx"), { recursive: true });
} else {
    mkdirSync(join(output, "whisper-tiny/onnx"), { recursive: true });
    copyFileSync(
        new URL("transformers.min.js", import.meta.resolve("@huggingface/transformers")),
        "dist/voice/transformers.js",
    );
    copyFileSync(new URL(import.meta.resolve("pdfjs-dist/build/pdf.worker.min.mjs")), "dist/pdf-worker.js");
    for (const ext of ["mjs", "wasm"]) {
        copyFileSync(
            new URL("ort-wasm-simd-threaded." + ext, import.meta.resolve("onnxruntime-web")),
            output + "/runtime." + ext,
        );
    }
}
if (existsSync(model)) {
    for (const [name, hash] of Object.entries(manifest)) {
        const local = join(model, name);
        if (download && !existsSync(local)) {
            const response = await fetch(
                "https://huggingface.co/Xenova/whisper-tiny/resolve/" + revision + "/" + name,
                { signal: AbortSignal.timeout(120000) },
            );
            if (!response.ok) {
                throw Error("Voice asset unavailable " + name);
            }
            const data = new Uint8Array(await response.arrayBuffer());
            if (createHash("sha256").update(data).digest("hex") !== hash) {
                throw Error("Invalid voice asset " + name);
            }
            writeFileSync(local, data);
        }
        if (!existsSync(local)) {
            throw Error("Run npm run setup:voice to complete the download.");
        }
        const data = readFileSync(local);
        if (createHash("sha256").update(data).digest("hex") !== hash) {
            throw Error("Verify local voice asset " + name);
        }
        if (!download) {
            const path = join(output, "whisper-tiny", name);
            if (data.length > 24 * 1024 * 1024) {
                const mid = Math.floor(data.length / 2);
                writeFileSync(path + ".1", data.subarray(0, mid));
                writeFileSync(path + ".2", data.subarray(mid));
            } else {
                writeFileSync(path, data);
            }
        }
    }
}
