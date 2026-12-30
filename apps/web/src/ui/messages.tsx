import { Check, Copy, Download, FileText, Film, Music2, Image as Photo, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import type { Attachment, Turn } from "../contracts/api.mts";
import { zh } from "../locale/zh.mts";
import { renderAnswer } from "./answer.mts";
import { request } from "./api.mts";
import { modelLabel, Warning } from "./common.tsx";

export function FileChip({
    file,
    remove,
}: {
    file: Pick<Attachment, "name" | "kind"> | Attachment;
    remove?: () => void;
}) {
    const Thumb = { image: Photo, video: Film, audio: Music2, document: FileText }[file.kind];
    const thumb = "images" in file ? file.images[0] : undefined;
    const detail =
        "text" in file && file.kind === "video"
            ? file.images.length + " " + zh.frames + " · " + (file.text ? zh.audio : zh.silent)
            : file.kind === "audio"
              ? zh.audio
              : "";
    return (
        <span className="chip">
            {thumb ? <img alt="" src={thumb} /> : <Thumb />}
            <span>
                <b>{file.name}</b>
                {detail && <small>{detail}</small>}
            </span>
            {remove && (
                <button className="icon" aria-label={zh.removeFile + " " + file.name} onClick={remove} type="button">
                    <X />
                </button>
            )}
        </span>
    );
}
function GeneratedImage({ name, id }: { name: string; id: string }) {
    const preview = useRef<HTMLElement>(null);
    const [src, show] = useState(""),
        [failed, fail] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        let url = "";
        const element = preview.current;
        if (!element) {
            return;
        }
        // 长对话只加载即将进入视口的私有图片。
        const observer = new IntersectionObserver(
            (entries) => {
                if (!entries.some((e) => e.isIntersecting) || controller.signal.aborted) {
                    return;
                }
                observer.disconnect();
                void request(name, "/images/" + id, undefined, controller.signal)
                    .then(async (r) => {
                        if (r.headers.get("content-type") !== "image/jpeg") {
                            throw Error("invalid_image");
                        }
                        const blob = await r.blob();
                        if (!controller.signal.aborted) {
                            url = URL.createObjectURL(blob);
                            show(url);
                        }
                    })
                    .catch(() => {
                        if (!controller.signal.aborted) {
                            fail(true);
                        }
                    });
            },
            { rootMargin: "480px" },
        );
        observer.observe(element);
        return () => {
            observer.disconnect();
            controller.abort();
            if (url) {
                URL.revokeObjectURL(url);
            }
        };
    }, [name, id]);
    if (failed) {
        return <Warning message={zh.imageFailed} />;
    }
    return (
        <figure className="generated" ref={preview}>
            {!src ? (
                <small role="status">{zh.loadImage}</small>
            ) : (
                <>
                    <img src={src} alt={zh.generated} loading="lazy" onError={() => fail(true)} />
                    <a href={src} download="ModelPort.jpg">
                        <Download size={16} />
                        {zh.download}
                    </a>
                </>
            )}
        </figure>
    );
}
export const Messages = memo(function Messages({
    name,
    turn,
    streaming = false,
    activity,
}: {
    name: string;
    turn: Turn;
    streaming?: boolean;
    activity?: string;
}) {
    const [copied, mark] = useState(false),
        [failed, fail] = useState(false);
    const waiting = streaming && !turn.answer;
    async function copy() {
        try {
            await navigator.clipboard.writeText(turn.answer);
            mark(true);
            fail(false);
        } catch {
            fail(true);
        }
    }
    return (
        <article className="exchange">
            <div className="uploads">
                {turn.files?.map((f) => (
                    <FileChip key={f.name} file={f} />
                ))}
            </div>
            <div className="question">{turn.question}</div>
            <div className="reply">
                <img width="28" height="28" src={waiting ? "/gull.webp" : "/port.svg"} alt={zh.assistant} />
                <div className="answer">
                    {turn.model && <small title={turn.model}>{modelLabel(turn.model)}</small>}
                    {streaming ? (
                        <div className={waiting ? "thinking" : "live"}>{turn.answer || activity || zh.typing}</div>
                    ) : (
                        <div className="prose">{renderAnswer(turn.answer, turn.sources)}</div>
                    )}
                    {streaming && activity && turn.answer && <small role="status">{activity}</small>}
                    {turn.image && <GeneratedImage key={turn.image} name={name} id={turn.image} />}
                    {turn.sources?.length ? (
                        <nav className="citations" aria-label={zh.sources}>
                            <span>{zh.sources}</span>
                            {turn.sources.map((s) => (
                                <a key={s.url} href={s.url} title={s.title} target="_blank" rel="noopener noreferrer">
                                    {new URL(s.url).hostname}
                                </a>
                            ))}
                        </nav>
                    ) : null}
                    {!streaming && turn.answer && (
                        <button
                            type="button"
                            className="icon"
                            title={copied ? zh.copied : zh.copy}
                            aria-label={copied ? zh.copied : zh.copy}
                            onClick={() => void copy()}
                            onBlur={() => mark(false)}
                        >
                            {copied ? <Check /> : <Copy />}
                        </button>
                    )}
                    {failed && <Warning message={zh.copyFail} />}
                </div>
            </div>
        </article>
    );
});
