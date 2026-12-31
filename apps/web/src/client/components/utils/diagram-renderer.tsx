import { createContext, type ReactNode, useState } from "react";

export interface Drawing {
    readonly blob: Blob;
    readonly width: number;
    readonly height: number;
}

async function draw(text: string, width: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./diagram.worker.ts", import.meta.url), { type: "module" });
    const result = Promise.withResolvers<Drawing | null>();
    const fail = () => result.resolve(null);
    const timer = window.setTimeout(fail, 10000);
    signal.addEventListener("abort", fail, { once: true });
    try {
        worker.onerror = fail;
        worker.onmessage = ({ data }: MessageEvent<unknown>) => {
            if (
                !Array.isArray(data) ||
                typeof data[0] !== "string" ||
                typeof data[1] !== "number" ||
                typeof data[2] !== "number"
            ) {
                return fail();
            }
            result.resolve({ blob: new Blob([data[0]], { type: "image/svg+xml" }), width: data[1], height: data[2] });
        };
        worker.postMessage([text, width]);
        return await result.promise;
    } finally {
        signal.removeEventListener("abort", fail);
        window.clearTimeout(timer);
        worker.terminate();
    }
}

// 一个对话一次只绘制一张图。预览切换到带引用的完整正文时，复用最近一次成功的绘制。
function renderer() {
    let queue = Promise.resolve();
    let last: { readonly text: string; readonly width: number; readonly drawing: Drawing } | undefined;
    function lookup(text: string, width: number) {
        return last?.text === text && last.width === width ? last.drawing : undefined;
    }
    function render(text: string, width: number, signal: AbortSignal) {
        const job = queue
            .then(async () => {
                const drawing = lookup(text, width) ?? (await draw(text, width, signal));
                if (drawing && !signal.aborted) {
                    last = { text, width, drawing };
                }
                return drawing;
            })
            .catch(() => null);
        queue = job.then(() => undefined);
        return job;
    }
    return { lookup, render };
}

export const DiagramRenderer = createContext<ReturnType<typeof renderer> | null>(null);

export function DiagramScope({ children }: { readonly children: ReactNode }) {
    const [instance] = useState(renderer);
    return <DiagramRenderer value={instance}>{children}</DiagramRenderer>;
}
