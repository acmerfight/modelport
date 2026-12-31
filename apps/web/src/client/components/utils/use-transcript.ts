import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Turn } from "../../../shared/contracts/api.ts";
import type { ReadingMatch } from "./matches.tsx";

export function useTranscript(rows: readonly Turn[], pending: Turn | undefined) {
    const [away, setAway] = useState(false);
    const [match, locate] = useState<ReadingMatch>();
    const log = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    // 自动滚动的事件可能晚于下一次排版。位置没变时，新增内容不代表用户向上翻阅。
    const pinnedTop = useRef<number | null>(0);
    const empty = !rows.length && !pending;
    const position = useCallback(() => {
        const box = log.current;
        if (box) {
            const nearEnd =
                box.scrollTop === pinnedTop.current || box.scrollTop + box.clientHeight >= box.scrollHeight - 48;
            pinnedTop.current = nearEnd ? box.scrollTop : null;
            setAway(!nearEnd);
        }
    }, []);
    const align = useCallback(() => {
        if (pinnedTop.current !== null && log.current) {
            log.current.scrollTop = log.current.scrollHeight;
        }
        position();
    }, [position]);
    useLayoutEffect(() => {
        if (rows.length || pending) {
            align();
        }
    }, [rows, pending, align]);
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
                pinnedTop.current = null;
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
        pinnedTop.current = 0;
        setAway(false);
        align();
    }
    function seekTo(data: readonly Turn[], term: string) {
        const seek = data.length > 0 && Boolean(term);
        locate(seek ? { term, index: 0 } : undefined);
        setAway(false);
        pinnedTop.current = seek ? null : 0;
        return seek;
    }
    return { away, match, locate, log, content, empty, position, latest, seekTo };
}
