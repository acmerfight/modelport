import { type RefObject, useEffect } from "react";

const reach = 56;
// 方向键和左右滑动切换附件，点图片以外的空白处关闭。图片放大或内容可横向滚动时，手势留给滚动。
export function useViewer(dialog: RefObject<HTMLDialogElement | null>, step: (by: 1 | -1) => void) {
    useEffect(() => {
        const box = dialog.current;
        if (box && !box.open) {
            box.showModal();
            // 默认会停在第一个按钮，也就是不可用的“上一个”。
            box.querySelector<HTMLElement>(".closeViewer")?.focus();
        }
    }, [dialog]);
    useEffect(() => {
        const box = dialog.current;
        if (!box) {
            return;
        }
        let from: { readonly x: number; readonly y: number } | undefined;
        const scrolls = (target: EventTarget | null) => {
            const area = target instanceof Element ? target.closest(".viewerBody") : null;
            return Boolean(area && area.scrollWidth > area.clientWidth + 1);
        };
        function key(event: KeyboardEvent) {
            const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
            if (
                (by === 1 || by === -1) &&
                !event.altKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                !scrolls(event.target)
            ) {
                event.preventDefault();
                step(by);
            }
        }
        function begin(event: TouchEvent) {
            const touch = event.touches.length === 1 ? event.touches[0] : undefined;
            const zoomed = (window.visualViewport?.scale ?? 1) > 1.01;
            from = touch && !zoomed && !scrolls(event.target) ? { x: touch.clientX, y: touch.clientY } : undefined;
        }
        function end(event: TouchEvent) {
            const touch = event.changedTouches[0];
            if (from && touch && !event.touches.length) {
                const x = touch.clientX - from.x;
                const y = touch.clientY - from.y;
                if (Math.abs(x) > reach && Math.abs(x) > Math.abs(y) * 1.5) {
                    step(x < 0 ? 1 : -1);
                }
            }
            from = undefined;
        }
        function outside(event: MouseEvent) {
            if (event.target instanceof Element && event.target.matches(".viewerBody.picture")) {
                box?.close();
            }
        }
        box.addEventListener("keydown", key);
        box.addEventListener("touchstart", begin, { passive: true });
        box.addEventListener("touchend", end);
        box.addEventListener("click", outside);
        return () => {
            box.removeEventListener("keydown", key);
            box.removeEventListener("touchstart", begin);
            box.removeEventListener("touchend", end);
            box.removeEventListener("click", outside);
        };
    }, [dialog, step]);
}
