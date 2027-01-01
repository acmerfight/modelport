import { type RefObject, useLayoutEffect, useState } from "react";

// 回答完成时会换成带引用的最终版本，选区会随旧节点消失。选中期间先保留预览，取消选中后再换。
export function useSelected(target: RefObject<HTMLElement | null>, streaming: boolean) {
    const [selected, select] = useState(false);
    const watching = streaming || selected;
    useLayoutEffect(() => {
        if (!watching) {
            return;
        }
        const check = () => {
            const selection = document.getSelection();
            select(
                Boolean(
                    selection &&
                        !selection.isCollapsed &&
                        target.current &&
                        selection.containsNode(target.current, true),
                ),
            );
        };
        document.addEventListener("selectionchange", check);
        return () => document.removeEventListener("selectionchange", check);
    }, [watching, target]);
    return selected;
}
