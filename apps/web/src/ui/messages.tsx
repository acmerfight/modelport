import { Check, Copy, FileText, Film, Music2, Image as Photo, X } from "lucide-react";
import { memo, useState } from "react";
import type { Attachment, Turn } from "../contracts/api.mts";
import { zh } from "../locale/zh.mts";
import { renderAnswer } from "./answer.mts";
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
export const Messages = memo(function Messages({ turn, streaming = false }: { turn: Turn; streaming?: boolean }) {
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
                        <div className={waiting ? "thinking" : "live"}>{turn.answer || zh.typing}</div>
                    ) : (
                        <div className="prose">{renderAnswer(turn.answer)}</div>
                    )}
                    {!streaming && (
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
