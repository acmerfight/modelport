import { z } from "zod";

type SpeechPipeline = (audio: Float32Array, settings: Record<string, number | string>) => Promise<unknown>;
interface Engine {
    env: {
        allowRemoteModels: boolean;
        allowLocalModels: boolean;
        localModelPath: string;
        useBrowserCache: boolean;
        useWasmCache: boolean;
        fetch: (url: string | URL) => Promise<Response>;
        backends: { onnx: { wasm: { numThreads: number; wasmPaths: { mjs: string; wasm: string } } } };
    };
    pipeline: (task: string, id: string, options: Record<string, string | boolean>) => Promise<SpeechPipeline>;
}
function isEngine(x: unknown): x is Engine {
    return z
        .object({
            env: z.object({ backends: z.object({ onnx: z.object({ wasm: z.object({}) }) }) }),
            pipeline: z.function(),
        })
        .safeParse(x).success;
}
async function transcribeAudio(audio: Float32Array) {
    const source = "/voice/transformers.js";
    const runtime: unknown = await import(/* @vite-ignore */ source);
    if (!isEngine(runtime)) {
        throw Error("voice");
    }
    const { env, pipeline } = runtime;
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = "/voice/";
    env.useBrowserCache = false;
    env.useWasmCache = false;
    const wasm = env.backends.onnx.wasm;
    if (wasm) {
        wasm.numThreads = 1;
        wasm.wasmPaths = {
            mjs: new URL("/voice/runtime.mjs", location.origin).href,
            wasm: new URL("/voice/runtime.wasm", location.origin).href,
        };
    }
    env.fetch = async (input) => {
        const url = new URL(input, location.origin);
        if (url.origin !== location.origin || !url.pathname.startsWith("/voice/")) {
            throw Error("blocked");
        }
        if (!url.pathname.endsWith("decoder_model_merged_quantized.onnx")) {
            return fetch(url);
        }
        const halves = await Promise.all(
            [".1", ".2"].map(async (ext) => {
                const res = await fetch(url.href + ext);
                if (!res.ok) {
                    throw Error("voice");
                }
                return res.arrayBuffer();
            }),
        );
        const data = new Blob(halves);
        return new Response(data, { headers: { "Content-Length": String(data.size) } });
    };
    const transcribe = await pipeline("automatic-speech-recognition", "whisper-tiny", {
        device: "wasm",
        dtype: "q8",
        local_files_only: true,
    });
    const result = await transcribe(audio, { chunk_length_s: 25, stride_length_s: 3, task: "transcribe" });
    return z.object({ text: z.string() }).parse(result).text.trim();
}
self.onmessage = (e: MessageEvent<unknown>) => {
    if (e.data instanceof Float32Array) {
        void transcribeAudio(e.data)
            .then((value) => self.postMessage(value))
            .catch(() => self.postMessage(null));
    }
};
