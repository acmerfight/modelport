import { Download, FileText, Film, MessageCircle, Music2, Pencil, Image as Photo, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import type { Attachment, Turn } from "../shared/contracts/api.ts";
import { zh } from "../shared/locale/zh.ts";
import { renderAnswer } from "./answer.ts";
import { request } from "./api.ts";
import { modelLabel, Warning } from "./common.tsx";
import { CopyAction } from "./copy.ts";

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
export type ImageChoice = { readonly id: string; readonly mode: "chat" | "image" };
type ImageActions = {
    onUse?: ((files: File[], choice: ImageChoice) => Promise<void>) | undefined;
    canEdit?: boolean;
};

function GeneratedImage({ name, id, seq, onUse, canEdit }: ImageActions & { name: string; id: string; seq: number }) {
    const preview = useRef<HTMLElement>(null);
    const viewer = useRef<HTMLDialogElement>(null);
    const [picture, show] = useState<{ url: string; blob: Blob }>(),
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
                        if (controller.signal.aborted) {
                            return;
                        }
                        url = URL.createObjectURL(blob);
                        // 解码后再替换占位，避免图片短暂塌缩，打断滚动跟随。
                        const image = new Image();
                        image.src = url;
                        await image.decode();
                        if (!controller.signal.aborted) {
                            show({ url, blob });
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
    const filename = zh.imageName(seq + 1);
    function select(mode: "chat" | "image") {
        if (picture && onUse) {
            void onUse([new File([picture.blob], filename, { type: "image/jpeg" })], { id, mode });
        }
    }
    return (
        <figure className="generated" ref={preview}>
            {!picture ? (
                <small role="status">{zh.loadImage}</small>
            ) : (
                <>
                    <button
                        className="preview"
                        type="button"
                        aria-label={zh.viewImage}
                        aria-haspopup="dialog"
                        onClick={() => viewer.current?.showModal()}
                    >
                        <img src={picture.url} alt={zh.generated} onError={() => fail(true)} />
                    </button>
                    <div className="imageActions">
                        <button type="button" disabled={!onUse} onClick={() => select("chat")}>
                            <MessageCircle />
                            {zh.askImage}
                        </button>
                        {canEdit && (
                            <button type="button" disabled={!onUse} onClick={() => select("image")}>
                                <Pencil />
                                {zh.editImage}
                            </button>
                        )}
                        <a href={picture.url} download={filename} aria-label={zh.download} title={zh.download}>
                            <Download />
                            <span>{zh.download}</span>
                        </a>
                    </div>
                    <dialog className="viewer" ref={viewer} aria-label={zh.generated}>
                        <button
                            className="icon"
                            type="button"
                            aria-label={zh.closeImage}
                            onClick={() => viewer.current?.close()}
                        >
                            <X />
                        </button>
                        <img src={picture.url} alt={zh.generated} loading="lazy" />
                    </dialog>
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
    onUse,
    canEdit = false,
}: ImageActions & {
    name: string;
    turn: Turn;
    streaming?: boolean;
    activity?: string;
}) {
    const waiting = streaming && !turn.answer;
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
                    {turn.image && (
                        <GeneratedImage
                            key={turn.image}
                            name={name}
                            id={turn.image}
                            seq={turn.seq}
                            onUse={onUse}
                            canEdit={canEdit}
                        />
                    )}
                    {turn.sources?.length ? (
                        <nav className="citations" aria-label={zh.sources}>
                            <span>{zh.sources}</span>
                            {turn.sources.map((s, index) => {
                                const host = new URL(s.url).hostname;
                                return (
                                    <a
                                        key={s.url}
                                        href={s.url}
                                        title={s.title}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                    >
                                        <span>[{index + 1}]</span>
                                        {s.title && s.title !== host && <b>{s.title}</b>}
                                        <span>{host}</span>
                                    </a>
                                );
                            })}
                        </nav>
                    ) : null}
                    {!streaming && turn.answer && <CopyAction label={zh.copy} read={() => turn.answer} compact />}
                </div>
            </div>
        </article>
    );
});
