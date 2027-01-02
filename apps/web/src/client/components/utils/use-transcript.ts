import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Turn } from "../../../shared/contracts/api.ts";
import type { ReadingMatch } from "./matches.tsx";

type ReadingPlace = { readonly seq: number; readonly offset: number };
type Places = {
    readonly place: (id: string) => ReadingPlace | undefined;
    readonly keepPlace: (id: string, place: ReadingPlace | undefined) => void;
};
// 提问停在顶部时留出的空白。
const gap = 16;
// 正在阅读的一轮，以及它的开头已滚出屏幕多少。
function placeIn(box: HTMLElement): ReadingPlace | undefined {
    const line = box.getBoundingClientRect().top + gap;
    const turns = [...box.querySelectorAll(".exchange")];
    const seq = turns.findLastIndex((turn) => turn.getBoundingClientRect().top <= line + 1);
    const turn = turns[seq];
    return turn ? { seq, offset: Math.round(line - turn.getBoundingClientRect().top) } : undefined;
}

export function useTranscript(
    id: string,
    rows: readonly Turn[],
    pending: Turn | undefined,
    { place, keepPlace }: Places,
) {
    const [away, setAway] = useState(false);
    const [match, locate] = useState<ReadingMatch>();
    const [sent, setSent] = useState<{ readonly id: string; readonly seq: number }>();
    const log = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    // 滚动原点在末尾。读者上翻时，记住从正文开头算起的位置。
    const anchor = useRef<{ readonly end: number; readonly top: number | "latest" } | null>({ end: 0, top: "latest" });
    // 刚发送的提问或上次读到的位置。读者自己滚动前，一直按它对齐。
    const held = useRef<ReadingPlace | undefined>(undefined);
    const shown = useRef<{ readonly id: string; readonly asked: number | undefined } | undefined>(undefined);
    const streaming = Boolean(pending);
    const asked = pending?.seq;
    const empty = !rows.length && !streaming;
    const position = useCallback(() => {
        const box = log.current;
        if (box) {
            const end = box.scrollHeight - box.clientHeight;
            if (anchor.current && anchor.current.top !== "latest" && anchor.current.end !== end) {
                return;
            }
            const nearEnd = box.scrollTop >= -48;
            const top = end + box.scrollTop;
            setAway(!nearEnd);
            // 只有读者自己滚到末尾才开始跟随，不把补偿滚动当成跟随。
            if (held.current && anchor.current && anchor.current.top !== "latest") {
                if (Math.abs(top - anchor.current.top) < 2) {
                    keepPlace(id, nearEnd ? undefined : placeIn(box));
                    return;
                }
                held.current = undefined;
            }
            anchor.current = { end, top: nearEnd ? "latest" : top };
            keepPlace(id, nearEnd ? undefined : placeIn(box));
        }
    }, [id, keepPlace]);
    const align = useCallback(() => {
        const box = log.current;
        const turn = held.current && box?.querySelectorAll(".exchange")[held.current.seq];
        if (box && turn && held.current) {
            const end = box.scrollHeight - box.clientHeight;
            const offset = turn.getBoundingClientRect().top - box.getBoundingClientRect().top;
            const top = Math.min(end, Math.max(0, end + box.scrollTop + offset + held.current.offset - gap));
            anchor.current = { end, top };
            if (Math.abs(end + box.scrollTop - top) >= 1) {
                box.scrollTop = top - end;
            }
        } else if (box && anchor.current) {
            const end = box.scrollHeight - box.clientHeight;
            const { top } = anchor.current;
            if (top === "latest" || anchor.current.end !== end) {
                box.scrollTop = top === "latest" ? 0 : top - end;
            }
            anchor.current = { top, end };
        }
        position();
    }, [position]);
    useLayoutEffect(() => {
        const previous = shown.current;
        shown.current = { id, asked };
        // 视口很矮时输入区排在阅读区下方。打开对话或发送后，先把阅读区带回视口。
        if (previous?.id !== id || (asked !== undefined && asked !== previous.asked)) {
            log.current?.scrollIntoView({ block: "end" });
        }
        if (previous?.id !== id) {
            // 打开对话时回到上次读到的位置。定位搜索结果时由命中内容决定。
            if (!match) {
                const start = place(id) ?? (asked === undefined ? undefined : { seq: asked, offset: 0 });
                held.current = start;
                anchor.current = { end: 0, top: "latest" };
                setSent(asked === undefined ? undefined : { id, seq: asked });
            }
        } else if (asked !== undefined && asked !== previous.asked && held.current?.seq !== asked && !away) {
            // 排队的提问自动发出。读者停在末尾才把它固定到顶部，正在读上文时不移动。
            held.current = { seq: asked, offset: 0 };
            setSent({ id, seq: asked });
        }
    }, [id, asked, match, away, place]);
    useLayoutEffect(() => {
        if (rows.length || streaming) {
            align();
        }
    }, [rows, streaming, align]);
    useLayoutEffect(() => {
        const observer = new ResizeObserver(align);
        if (log.current) {
            observer.observe(log.current);
        }
        // 图片解码会改变内容高度，此时滚动容器的尺寸可能没有变化。
        if (!empty && content.current) {
            observer.observe(content.current);
        }
        return () => observer.disconnect();
    }, [align, empty]);
    useLayoutEffect(() => {
        const box = log.current;
        if (!box) {
            return;
        }
        // 展开长来源列表时，把开头留在视口内，避免自动跟随把收起入口卷走。
        const reveal = ({ target }: Event) => {
            if (target instanceof HTMLDetailsElement && target.open) {
                held.current = undefined;
                anchor.current = null;
                const group = target.closest(".answerActions") ?? target;
                group.scrollIntoView({ block: group.clientHeight > box.clientHeight ? "start" : "nearest" });
                position();
            }
        };
        box.addEventListener("toggle", reveal, true);
        return () => box.removeEventListener("toggle", reveal, true);
    }, [position]);
    function latest() {
        held.current = undefined;
        locate(undefined);
        anchor.current = { end: 0, top: "latest" };
        setAway(false);
        align();
        log.current?.scrollIntoView({ block: "end" });
    }
    // 发送后把问题放在视口顶部，从回答开头读起。下一次布局时再测量实际位置。
    function begin(seq: number) {
        locate(undefined);
        setSent({ id, seq });
        setAway(false);
        held.current = { seq, offset: 0 };
        anchor.current = null;
    }
    function seekTo(data: readonly Turn[], term: string) {
        const seek = data.length > 0 && Boolean(term);
        locate(seek ? { term, index: 0 } : undefined);
        if (seek) {
            held.current = undefined;
            anchor.current = null;
            setSent(undefined);
            setAway(false);
        }
        return seek;
    }
    const fresh = sent?.id === id ? sent.seq : undefined;
    return { away, match, fresh, locate, log, content, empty, position, latest, begin, seekTo };
}
