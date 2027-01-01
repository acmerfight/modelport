import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Turn } from "../../../shared/contracts/api.ts";
import type { ReadingMatch } from "./matches.tsx";

export function useTranscript(rows: readonly Turn[], pending: Turn | undefined) {
    const [away, setAway] = useState(false);
    const [match, locate] = useState<ReadingMatch>();
    const log = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    // 滚动原点在末尾。读者上翻时，记住从正文开头算起的位置。
    const anchor = useRef<{ readonly end: number; readonly top: number | "latest" } | null>({ end: 0, top: "latest" });
    const streaming = Boolean(pending);
    const empty = !rows.length && !streaming;
    const position = useCallback(() => {
        const box = log.current;
        if (box) {
            const end = box.scrollHeight - box.clientHeight;
            if (anchor.current && anchor.current.top !== "latest" && anchor.current.end !== end) {
                return;
            }
            const nearEnd = box.scrollTop >= -48;
            anchor.current = { end, top: nearEnd ? "latest" : end + box.scrollTop };
            setAway(!nearEnd);
        }
    }, []);
    const align = useCallback(() => {
        const box = log.current;
        if (box && anchor.current) {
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
        locate(undefined);
        anchor.current = { end: 0, top: "latest" };
        setAway(false);
        align();
    }
    function seekTo(data: readonly Turn[], term: string) {
        const seek = data.length > 0 && Boolean(term);
        locate(seek ? { term, index: 0 } : undefined);
        setAway(false);
        anchor.current = seek ? null : { end: 0, top: "latest" };
        return seek;
    }
    return { away, match, locate, log, content, empty, position, latest, seekTo };
}
