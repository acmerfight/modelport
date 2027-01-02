import {
    ArrowUpRight,
    BookOpen,
    ChevronDown,
    Download,
    FileText,
    Film,
    MessageCircle,
    Music2,
    Pencil,
    Image as Photo,
    RotateCcw,
    X,
} from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Attachment, Source, Turn } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import type { ImageChoice } from "../view-models/draft.ts";
import { copyAnswer, renderAnswer, StreamingAnswer } from "./answer.ts";
import { modelLabel, Warning } from "./common.tsx";
import { CopyAction } from "./copy.ts";
import { useSelected } from "./utils/use-selected.ts";

export function FileChip({
    file,
    remove,
}: {
    readonly file: Pick<Attachment, "name" | "kind"> | Attachment;
    readonly remove?: () => void;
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
// 中文按一个字、其他字符按半个字估算。超过约八行的提问先收起，发送后能直接看到回答。
function isLong(text: string) {
    const width = Array.from(text).reduce((sum, letter) => sum + (letter.charCodeAt(0) > 255 ? 1 : 0.5), 0);
    return width > 300 || text.split("\n").length > 10;
}
// 引用的段落以 “> ” 开头，显示成引用块，其余文字保持原样。
function quoted(text: string) {
    const parts = text.split(/((?:^> ?.*(?:\n|$))+)/m);
    if (parts.length === 1) {
        return text;
    }
    const blocks = parts.map((part) => part.replace(/^\n+|\n+$/g, "")).filter(Boolean);
    return blocks.map((part, index) => {
        const quote = /^> ?/.test(part);
        const Block = quote ? "blockquote" : "div";
        // biome-ignore lint/suspicious/noArrayIndexKey: 提问发出后不再变化，段落没有其他标识。
        return <Block key={index}>{quote ? part.replace(/^> ?/gm, "") : part}</Block>;
    });
}
function Question({ text }: { readonly text: string }) {
    const [open, setOpen] = useState(false);
    const long = isLong(text);
    return (
        <div className={long && !open ? "question folded" : "question"}>
            <div>{quoted(text)}</div>
            {long && (
                <button type="button" className="fold" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
                    {open ? zh.showLess : zh.showAll}
                </button>
            )}
        </div>
    );
}
type ImageActions = {
    readonly image: (id: string, signal: AbortSignal) => Promise<Blob>;
    readonly onUse?: ((files: readonly File[], choice: ImageChoice) => Promise<void>) | undefined;
    readonly canEdit?: boolean;
};

function GeneratedImage({
    image: loadImage,
    id,
    seq,
    onUse,
    canEdit,
}: ImageActions & { readonly id: string; readonly seq: number }) {
    const preview = useRef<HTMLElement>(null);
    const viewer = useRef<HTMLDialogElement>(null);
    const [picture, show] = useState<{ readonly url: string; readonly blob: Blob }>(),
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
                void loadImage(id, controller.signal)
                    .then(async (blob) => {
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
    }, [loadImage, id]);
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
                    <dialog className="viewer" ref={viewer} aria-label={zh.generated} closedby="any">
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
function Sources({
    group,
    sources,
    reference = false,
}: {
    readonly group: string;
    readonly sources: readonly Source[];
    readonly reference?: boolean;
}) {
    return (
        <details className="sources" name={group}>
            <summary>
                <BookOpen />
                {reference ? zh.referenceCount(sources.length) : zh.sourceCount(sources.length)}
                <ChevronDown />
            </summary>
            <nav className="citations" aria-label={reference ? zh.references : zh.sources}>
                {sources.map((s, index) => {
                    const host = new URL(s.url).hostname;
                    const title = s.title && s.title !== host ? s.title : "";
                    return (
                        <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer">
                            <span>{reference ? "·" : `[${index + 1}]`}</span>
                            <span>{title || host}</span>
                            {title && <small>{host}</small>}
                            <ArrowUpRight />
                        </a>
                    );
                })}
            </nav>
        </details>
    );
}

// 短等待不显示数字。超过十秒才说明已用时间，让人知道仍在处理。
function Elapsed({ since }: { readonly since: number }) {
    const [now, tick] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => tick(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    const seconds = Math.floor((now - since) / 1000);
    return seconds < 10 ? null : (
        <span className="elapsed" aria-hidden="true">
            {zh.elapsed(seconds)}
        </span>
    );
}

export const Messages = memo(function Messages({
    image,
    turn,
    streaming = false,
    showModel = false,
    activity,
    since,
    onUse,
    canEdit = false,
    fresh = false,
    onRevise,
    onRegenerate,
}: ImageActions & {
    readonly turn: Turn;
    readonly streaming?: boolean;
    readonly showModel?: boolean;
    readonly activity?: string | undefined;
    readonly since?: number | undefined;
    readonly fresh?: boolean;
    readonly onRevise?: (() => void) | undefined;
    readonly onRegenerate?: (() => Promise<void>) | undefined;
}) {
    const sourceGroup = useId();
    const waiting = streaming && !turn.answer;
    const body = useRef<HTMLDivElement>(null);
    const preview = useSelected(body, streaming) || streaming;
    const model = showModel ? turn.model : undefined;
    // 重新渲染会重建代码块，丢掉复制结果和焦点。回答不变时沿用同一份内容。
    const settled = useMemo(
        () => (preview ? null : renderAnswer(turn.answer, turn.sources, turn.citations, turn.references)),
        [preview, turn],
    );
    return (
        <article className={fresh ? "exchange fresh" : "exchange"}>
            <h2 className="spoken">{zh.asked}</h2>
            <div className="uploads">
                {turn.files?.map((f) => (
                    <FileChip key={f.name} file={f} />
                ))}
            </div>
            <div className="asked">
                {onRevise && (
                    <button type="button" className="icon" aria-label={zh.revise} title={zh.revise} onClick={onRevise}>
                        <Pencil />
                    </button>
                )}
                <Question text={turn.question} />
            </div>
            <div className="reply">
                <h2 className="spoken">{zh.replied}</h2>
                <div className="answer">
                    {waiting ? (
                        <div className="thinking">
                            <img width="36" height="24" src="/gull.webp" alt="" />
                            {activity || zh.typing}
                            {since !== undefined && <Elapsed since={since} />}
                        </div>
                    ) : (
                        <div ref={body} className={streaming ? "prose live" : "prose"} aria-busy={streaming}>
                            {settled ?? <StreamingAnswer text={turn.answer} />}
                        </div>
                    )}
                    {streaming && activity && turn.answer && <small>{activity}</small>}
                    {turn.image && (
                        <GeneratedImage
                            key={turn.image}
                            image={image}
                            id={turn.image}
                            seq={turn.seq}
                            onUse={onUse}
                            canEdit={canEdit}
                        />
                    )}
                    {!streaming && (
                        <div className="answerActions">
                            {turn.answer && <CopyAction label={zh.copy} read={() => copyAnswer(turn)} compact />}
                            {onRegenerate && (
                                <button
                                    type="button"
                                    className="icon"
                                    aria-label={zh.regenerate}
                                    title={zh.regenerateHint}
                                    onClick={() => void onRegenerate()}
                                >
                                    <RotateCcw />
                                </button>
                            )}
                            {turn.stopped && <small>{zh.stoppedReply}</small>}
                            {model && <small title={model}>{modelLabel(model)}</small>}
                            {turn.sources?.length ? <Sources group={sourceGroup} sources={turn.sources} /> : null}
                            {turn.references?.length ? (
                                <Sources group={sourceGroup} sources={turn.references} reference />
                            ) : null}
                        </div>
                    )}
                </div>
            </div>
        </article>
    );
});
