import { z } from "zod";
import { MediaError, speechTimeout } from "./media-error.ts";

type SpeechPipeline = (audio: Float32Array, settings: Readonly<Record<string, number | string>>) => Promise<unknown>;
interface Engine {
    readonly env: {
        readonly allowRemoteModels: boolean;
        readonly allowLocalModels: boolean;
        readonly localModelPath: string;
        readonly useBrowserCache: boolean;
        readonly useWasmCache: boolean;
        readonly fetch: (url: string | URL) => Promise<Response>;
        readonly backends: {
            readonly onnx: {
                readonly wasm: {
                    readonly numThreads: number;
                    readonly wasmPaths: { readonly mjs: string; readonly wasm: string };
                };
            };
        };
    };
    readonly pipeline: (
        task: string,
        id: string,
        options: Readonly<Record<string, string | boolean>>,
    ) => Promise<SpeechPipeline>;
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
    const signal = AbortSignal.timeout(speechTimeout);
    const source = "/voice/transformers.js";
    const runtime: unknown = await import(/* @vite-ignore */ source);
    if (!isEngine(runtime)) {
        throw new MediaError("audioFail");
    }
    const { env, pipeline } = runtime;
    const wasm = env.backends.onnx.wasm;
    Object.assign(wasm, {
        numThreads: 1,
        wasmPaths: {
            mjs: new URL("/voice/runtime.mjs", location.origin).href,
            wasm: new URL("/voice/runtime.wasm", location.origin).href,
        },
    } satisfies typeof wasm);
    const localFetch: Engine["env"]["fetch"] = async (input) => {
        const url = new URL(input, location.origin);
        if (url.origin !== location.origin || !url.pathname.startsWith("/voice/")) {
            throw new MediaError("audioFail");
        }
        if (!url.pathname.endsWith("decoder_model_merged_quantized.onnx")) {
            return fetch(url, { signal });
        }
        const halves = await Promise.all(
            [".1", ".2"].map(async (ext) => {
                const res = await fetch(url.href + ext, { signal });
                if (!res.ok) {
                    throw new MediaError("audioFail");
                }
                return res.arrayBuffer();
            }),
        );
        const data = new Blob(halves);
        return new Response(data, { headers: { "Content-Length": String(data.size) } });
    };
    Object.assign(env, {
        allowRemoteModels: false,
        allowLocalModels: true,
        localModelPath: "/voice/",
        useBrowserCache: false,
        useWasmCache: false,
        fetch: localFetch,
        backends: env.backends,
    } satisfies Engine["env"]);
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
            .catch(() => self.postMessage({ code: "audioFail" }));
    }
};
