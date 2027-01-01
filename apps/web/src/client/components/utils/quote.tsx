import { TextQuote } from "lucide-react";
import { type RefObject, useLayoutEffect, useState } from "react";
import { zh } from "../../../shared/locale/zh.ts";

// 系统的选字菜单在触屏上通常出现在上方，引用按钮放到下方避开。
const touch = matchMedia("(pointer: coarse)");
const size = { width: 84, height: 44 };
type Spot = { readonly text: string; readonly left: number; readonly top: number };

// 公式取源码，表格用制表符分列，按钮不算正文。浏览器自带的文字会把公式重复两遍。
function readable(selected: Range) {
    const range = selected.cloneRange();
    const formulaAt = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(".formula");
    const [first, last] = [formulaAt(range.startContainer), formulaAt(range.endContainer)];
    if (first) {
        range.setStartBefore(first);
    }
    if (last) {
        range.setEndAfter(last);
    }
    const copy = range.cloneContents();
    for (const control of copy.querySelectorAll("button, .diagramHead")) {
        control.remove();
    }
    for (const formula of copy.querySelectorAll<HTMLElement>(".formula")) {
        formula.replaceWith(formula.dataset["source"] ?? "");
    }
    for (const cell of copy.querySelectorAll("td, th")) {
        cell.append("\t");
    }
    for (const block of copy.querySelectorAll("p, li, tr, pre, blockquote, h1, h2, h3, h4, h5, h6")) {
        block.append("\n");
    }
    return (copy.textContent ?? "").replace(/[ \t]+\n/g, "\n").trim();
}

function selectedIn(log: HTMLElement | null): Spot | undefined {
    const selection = document.getSelection();
    if (!log || !selection || selection.isCollapsed || !selection.rangeCount) {
        return undefined;
    }
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const answer = (node instanceof Element ? node : node.parentElement)?.closest(".prose");
    const text = answer ? readable(range) : "";
    const box = log.getBoundingClientRect();
    const rect = range.getBoundingClientRect();
    if (!log.contains(answer ?? null) || !text || rect.bottom < box.top || rect.top > box.bottom) {
        return undefined;
    }
    const above = rect.top - size.height - 4;
    const top = touch.matches || above < box.top ? rect.bottom + 8 : above;
    const center = rect.left + (rect.width - size.width) / 2;
    return {
        text,
        left: Math.min(box.right - size.width - 8, Math.max(box.left + 8, center)),
        top: Math.min(box.bottom - size.height - 8, top),
    };
}

// 只在选中回答文字时出现，不占固定位置。
export function QuoteSelection({
    log,
    quote,
}: {
    readonly log: RefObject<HTMLElement | null>;
    readonly quote: (text: string) => void;
}) {
    const [spot, show] = useState<Spot>();
    useLayoutEffect(() => {
        let dragging = false;
        const check = () => show(dragging ? undefined : selectedIn(log.current));
        const press = (event: PointerEvent) => {
            dragging =
                event.pointerType === "mouse" && !(event.target instanceof Element && event.target.closest(".quote"));
            check();
        };
        const release = () => {
            dragging = false;
            // 单击取消选择发生在松开之后，下一帧再读取。
            requestAnimationFrame(check);
        };
        const box = log.current;
        document.addEventListener("selectionchange", check);
        document.addEventListener("pointerdown", press);
        document.addEventListener("pointerup", release);
        box?.addEventListener("scroll", check, { passive: true });
        return () => {
            document.removeEventListener("selectionchange", check);
            document.removeEventListener("pointerdown", press);
            document.removeEventListener("pointerup", release);
            box?.removeEventListener("scroll", check);
        };
    }, [log]);
    return (
        spot && (
            <button
                type="button"
                className="quote"
                style={{ left: spot.left, top: spot.top }}
                // 按下时保留选区，否则点击前选中的文字就没了。
                onPointerDown={(event) => event.preventDefault()}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                    document.getSelection()?.removeAllRanges();
                    show(undefined);
                    quote(spot.text);
                }}
            >
                <TextQuote />
                {zh.quote}
            </button>
        )
    );
}
