import { accepted } from "../../shared/contracts/accepted.ts";
import { type Attachment, attachments } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { MediaError, speechTimeout } from "./media-error.ts";

// 只供页面显示，不随附件发送。
export type Detail =
    | { readonly kind: "image"; readonly width: number; readonly height: number }
    | { readonly kind: "pages"; readonly count: number }
    | { readonly kind: "timed"; readonly seconds: number }
    | { readonly kind: "text" };
export type Prepared = { readonly file: Attachment; readonly detail: Detail; readonly size: number };
// 编码只算一次。图片可达数 MB，不能在每次输入时重算。
export const measured = (file: Attachment, detail: Detail): Prepared => ({
    file,
    detail,
    size: JSON.stringify(file).length,
});
function canvas(width: number, height: number, limit: number) {
    if (!width || !height || width * height > 50000000) {
        throw new MediaError("cannotRead");
    }
    const ratio = Math.min(1, limit / Math.max(width, height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(width * ratio));
    c.height = Math.max(1, Math.round(height * ratio));
    const ctx = c.getContext("2d", { alpha: false });
    if (!ctx) {
        throw new MediaError("cannotRead");
    }
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, c.width, c.height);
    return { c, ctx, ratio };
}
function picture(source: CanvasImageSource, w: number, h: number, limit: number) {
    const { c, ctx } = canvas(w, h, limit);
    ctx.drawImage(source, 0, 0, c.width, c.height);
    return { url: c.toDataURL("image/jpeg", 0.82), width: c.width, height: c.height };
}
async function image(file: File, signal: AbortSignal) {
    const bitmap = await createImageBitmap(file);
    try {
        signal.throwIfAborted();
        return picture(bitmap, bitmap.width, bitmap.height, 1600);
    } finally {
        bitmap.close();
    }
}
async function pdf(file: File, signal: AbortSignal) {
    const lib = await import("pdfjs-dist");
    lib.GlobalWorkerOptions.workerSrc = "/pdf-worker.js";
    const data = await file.arrayBuffer();
    signal.throwIfAborted();
    const job = lib.getDocument({
        data,
        disableFontFace: true,
        useSystemFonts: true,
        maxImageSize: 16000000,
        useWasm: false,
        stopAtErrors: true,
    });
    let disposal: Promise<void> | undefined;
    function destroy() {
        disposal ??= job.destroy();
        void disposal.catch(() => undefined);
    }
    signal.addEventListener("abort", destroy, { once: true });
    try {
        const doc = await job.promise;
        signal.throwIfAborted();
        if (doc.numPages > 24) {
            throw new MediaError("pdfLimit");
        }
        const images: string[] = [],
            text: string[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
            signal.throwIfAborted();
            const page = await doc.getPage(i);
            const parts = await page.getTextContent();
            const value = parts.items
                .map((item) => ("str" in item ? item.str : ""))
                .join(" ")
                .trim();
            if (value) {
                if (text.reduce((n, part) => n + part.length + 1, value.length) > 48000) {
                    throw new MediaError("fileLimit");
                }
                text.push(value);
            }
            if (doc.numPages <= 5) {
                const viewport = page.getViewport({ scale: 1.75 });
                const { c, ratio } = canvas(viewport.width, viewport.height, 1280);
                await page.render({ canvas: c, viewport: page.getViewport({ scale: ratio * 1.75 }) }).promise;
                images.push(c.toDataURL("image/jpeg", 0.8));
            } else if (!value) {
                throw new MediaError("pdfLimit");
            }
            page.cleanup();
        }
        return { images, text: text.join("\n"), count: doc.numPages };
    } finally {
        signal.removeEventListener("abort", destroy);
        await (disposal ?? job.destroy());
    }
}
async function office(file: File, ext: string, signal: AbortSignal) {
    const { unzipSync } = await import("fflate");
    const match =
        ext === "docx"
            ? /^word\/document\.xml$/
            : ext === "pptx"
              ? /^ppt\/slides\/slide\d+\.xml$/
              : /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/;
    let size = 0;
    const data = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    const entries = unzipSync(data, {
        filter: (entry) => {
            if (!match.test(entry.name)) {
                return false;
            }
            size += entry.originalSize;
            if (size > 5000000) {
                throw new MediaError("fileLimit");
            }
            return true;
        },
    });
    const xml = (key: string) => {
        const bytes = entries[key];
        if (!bytes) {
            throw new MediaError("cannotRead");
        }
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (/<!DOCTYPE/i.test(raw)) {
            throw new MediaError("cannotRead");
        }
        const root = new DOMParser().parseFromString(raw, "application/xml");
        if (root.querySelector("parsererror")) {
            throw new MediaError("cannotRead");
        }
        return root;
    };
    const lines: string[] = [],
        strings: string[] = [];
    let remaining = 48000;
    function append(value: string) {
        remaining -= value.length + (lines.length ? 1 : 0);
        if (remaining < 0) {
            throw new MediaError("fileLimit");
        }
        lines.push(value);
    }
    for (const key of Object.keys(entries).sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
        const root = xml(key);
        if (key === "xl/sharedStrings.xml") {
            for (const item of root.getElementsByTagNameNS("*", "si")) {
                strings.push(item.textContent ?? "");
            }
        } else if (ext === "xlsx") {
            for (const row of root.getElementsByTagNameNS("*", "row")) {
                let line = "",
                    next = 1;
                for (const cell of row.getElementsByTagNameNS("*", "c")) {
                    // 表格会省略空单元格，需按列坐标补齐，否则数据会对应到错误的表头。
                    const ref = cell.getAttribute("r");
                    const column = ref?.match(/^([A-Z]{1,3})[1-9]\d*$/)?.[1];
                    if (ref && !column) {
                        throw new MediaError("cannotRead");
                    }
                    const index = column ? Array.from(column).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) : next;
                    if (index < next || index > 16384) {
                        throw new MediaError("cannotRead");
                    }
                    const raw = cell.getElementsByTagNameNS("*", "v")[0]?.textContent ?? cell.textContent ?? "";
                    const value = cell.getAttribute("t") === "s" ? strings[Number(raw)] : raw;
                    if (value === undefined) {
                        throw new MediaError("cannotRead");
                    }
                    const gap = index - next + (next > 1 ? 1 : 0);
                    if (line.length + gap + value.length > remaining) {
                        throw new MediaError("fileLimit");
                    }
                    line += "\t".repeat(gap) + value.replace(/[\t\r\n]+/g, " ");
                    next = index + 1;
                }
                append(line);
            }
        } else {
            for (const para of root.getElementsByTagNameNS("*", "p")) {
                append(para.textContent ?? "");
            }
        }
    }
    return lines.join("\n").trim();
}
function framesReady(v: HTMLVideoElement, event: "loadedmetadata" | "seeked", signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        function cleanup() {
            clearTimeout(timer);
            signal.removeEventListener("abort", error);
            v.removeEventListener(event, ok);
            v.removeEventListener("error", error);
        }
        function ok() {
            cleanup();
            resolve();
        }
        function error() {
            cleanup();
            reject(new MediaError("cannotRead"));
        }
        const timer = setTimeout(error, 15000);
        v.addEventListener(event, ok, { once: true });
        v.addEventListener("error", error, { once: true });
        signal.addEventListener("abort", error, { once: true });
        if (signal.aborted) {
            error();
        }
    });
}
async function inspect(file: File, video: boolean, signal: AbortSignal) {
    const url = URL.createObjectURL(file),
        v = document.createElement("video"),
        images: string[] = [];
    try {
        v.preload = "auto";
        v.muted = true;
        v.playsInline = true;
        const ready = framesReady(v, "loadedmetadata", signal);
        v.src = url;
        await ready;
        if (!(v.duration > 0 && v.duration <= 120)) {
            throw new MediaError("duration");
        }
        if (video) {
            const n = Math.min(6, Math.max(2, Math.ceil(v.duration)));
            for (let i = 0; i < n; i++) {
                signal.throwIfAborted();
                const at = framesReady(v, "seeked", signal);
                v.currentTime = v.duration * ((i + 0.5) / n);
                await at;
                images.push(picture(v, v.videoWidth, v.videoHeight, 768).url);
            }
        }
        return { images, seconds: v.duration };
    } finally {
        v.removeAttribute("src");
        v.load();
        URL.revokeObjectURL(url);
    }
}
async function speech(file: File, video: boolean, signal: AbortSignal) {
    const decoder = new OfflineAudioContext(1, 1, 16000);
    const audio = await decoder.decodeAudioData(await file.arrayBuffer()).catch(() => null);
    if (!audio) {
        if (video) {
            return "";
        }
        throw new MediaError("audioFail");
    }
    if (audio.duration > 121) {
        throw new MediaError("duration");
    }
    const samples = audio.getChannelData(0);
    if (!samples.some((x) => Math.abs(x) > 0.003)) {
        return "";
    }
    signal.throwIfAborted();
    const worker = new Worker(new URL("./speech.ts", import.meta.url), { type: "module" });
    try {
        return await new Promise<string>((resolve, reject) => {
            const fail = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", fail);
                reject(new MediaError("audioFail"));
            };
            const timer = setTimeout(fail, speechTimeout);
            signal.addEventListener("abort", fail, { once: true });
            worker.onerror = fail;
            worker.onmessage = (e: MessageEvent<unknown>) => {
                if (typeof e.data !== "string") {
                    fail();
                    return;
                }
                clearTimeout(timer);
                signal.removeEventListener("abort", fail);
                resolve(e.data);
            };
            worker.postMessage(samples);
        });
    } finally {
        worker.terminate();
    }
}
export async function prepare(file: File, parent: AbortSignal, progress: (text: string) => void): Promise<Prepared> {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(speechTimeout + 30000)]);
    signal.throwIfAborted();
    // Native codecs can finish after cancellation. Release the caller immediately and discard late output.
    const { promise, reject } = Promise.withResolvers<never>();
    const cancel = () => reject(new MediaError("cannotRead"));
    signal.addEventListener("abort", cancel, { once: true });
    try {
        return await Promise.race([
            promise,
            decode(file, signal, (message) => {
                if (!signal.aborted) {
                    progress(message);
                }
            }),
        ]);
    } finally {
        signal.removeEventListener("abort", cancel);
    }
}
async function decode(file: File, signal: AbortSignal, progress: (text: string) => void): Promise<Prepared> {
    const name = file.name,
        ext = name.split(".").pop()?.toLowerCase() ?? "";
    if (!file.size || file.size > 25 * 1024 * 1024 || name.length > 150) {
        throw new MediaError("fileLimit");
    }
    if (!accepted.split(",").includes("." + ext)) {
        throw new MediaError("format");
    }
    progress(zh.reading);
    let kind: Attachment["kind"] = "document",
        text = "",
        images: string[] = [],
        detail: Detail = { kind: "text" };
    if (["jpg", "jpeg", "png", "webp", "gif"].includes(ext)) {
        kind = "image";
        const { url, ...extent } = await image(file, signal);
        images = [url];
        detail = { kind: "image", ...extent };
    } else if (ext === "pdf") {
        const pages = await pdf(file, signal);
        ({ text, images } = pages);
        detail = { kind: "pages", count: pages.count };
    } else if (["docx", "xlsx", "pptx"].includes(ext)) {
        text = await office(file, ext, signal);
    } else if (["txt", "csv", "json", "md", "tsv"].includes(ext)) {
        if (file.size > 200000) {
            throw new MediaError("fileLimit");
        }
        text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()).trim();
        if (text.includes("\0")) {
            throw new MediaError("cannotRead");
        }
    } else {
        const video = ["mp4", "mov", "webm", "m4v"].includes(ext);
        kind = video ? "video" : "audio";
        const clip = await inspect(file, video, signal);
        images = clip.images;
        detail = { kind: "timed", seconds: clip.seconds };
        progress(zh.transcribing);
        text = await speech(file, video, signal);
        if (!video && !text) {
            throw new MediaError("noSpeech");
        }
    }
    signal.throwIfAborted();
    if (!text && !images.length) {
        throw new MediaError("cannotRead");
    }
    const [result] = attachments.safeParse([{ name, kind, text, images }]).data ?? [];
    if (!result) {
        throw new MediaError("fileLimit");
    }
    return measured(result, detail);
}
