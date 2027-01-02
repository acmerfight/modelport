import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { type RefObject, useLayoutEffect, useState } from "react";
import { zh } from "../../../shared/locale/zh.ts";

// 与历史搜索的 SQLite lower() 一致，避免改变文本节点的字符偏移。
function fold(text: string) {
    return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function locate(log: HTMLElement, term: string, index: number) {
    const needle = fold(term);
    let count = 0;
    let hit: Range | undefined;
    // 只标记渲染后的正文，不改写 Markdown、代码或剪贴板内容。
    for (const part of log.querySelectorAll<HTMLElement>(".question, .prose, [data-file]")) {
        // 文件名中间有省略，图片也不显示文件名。命中时定位到整个附件。
        if (part.dataset["file"] !== undefined) {
            if (fold(part.dataset["file"]).includes(needle)) {
                if (count === index) {
                    hit = document.createRange();
                    hit.selectNodeContents(part);
                }
                count++;
            }
            continue;
        }
        const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            if (node.parentElement?.closest("button, .diagramHead, .katex-mathml")) {
                continue;
            }
            const text = fold(node.textContent ?? "");
            for (
                let offset = text.indexOf(needle);
                offset >= 0;
                offset = text.indexOf(needle, offset + needle.length)
            ) {
                if (count === index) {
                    hit = document.createRange();
                    hit.setStart(node, offset);
                    hit.setEnd(node, offset + needle.length);
                }
                count++;
            }
        }
    }
    return { hit, count };
}

export type ReadingMatch = { readonly term: string; readonly index: number };
export function Matches({
    log,
    selection,
    select,
}: {
    readonly log: RefObject<HTMLDivElement | null>;
    readonly selection: ReadingMatch;
    readonly select: (value?: ReadingMatch) => void;
}) {
    const [total, setTotal] = useState(0);
    const { term, index } = selection;
    useLayoutEffect(() => {
        const box = log.current;
        if (!box || !selection.term) {
            return;
        }
        const { hit, count } = locate(box, selection.term, selection.index);
        setTotal(count);
        if (!hit) {
            box.scrollTop = 0;
            return;
        }
        if (CSS.highlights) {
            CSS.highlights.set("found", new Highlight(hit));
        }
        const rect = hit.getBoundingClientRect();
        box.scrollTop += rect.top - box.getBoundingClientRect().top - box.clientHeight * 0.36;
        const scroller = hit.startContainer.parentElement?.closest("pre, .tableScroll");
        if (scroller && scroller.scrollWidth > scroller.clientWidth) {
            const bounds = scroller.getBoundingClientRect();
            if (rect.left < bounds.left || rect.right > bounds.right) {
                scroller.scrollLeft += rect.left - bounds.left - Math.max(0, (scroller.clientWidth - rect.width) / 2);
            }
        }
        return () => {
            CSS.highlights?.delete("found");
        };
    }, [log, selection]);
    return (
        <div className="matches">
            <Search aria-hidden="true" />
            <strong>{term}</strong>
            <small role="status">{total ? index + 1 + " / " + total : zh.hiddenHit}</small>
            {total > 1 && (
                <>
                    <button
                        type="button"
                        className="icon"
                        aria-label={zh.previousHit}
                        title={zh.previousHit}
                        onClick={() => select({ term, index: (index + total - 1) % total })}
                    >
                        <ChevronUp />
                    </button>
                    <button
                        type="button"
                        className="icon"
                        aria-label={zh.nextHit}
                        title={zh.nextHit}
                        onClick={() => select({ term, index: (index + 1) % total })}
                    >
                        <ChevronDown />
                    </button>
                </>
            )}
            <button
                type="button"
                className="icon"
                aria-label={zh.closeHits}
                title={zh.closeHits}
                onClick={() => select()}
            >
                <X />
            </button>
        </div>
    );
}
