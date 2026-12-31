import katex from "katex";
import "katex/dist/katex.min.css";
import { useCallback } from "react";

export default function Formula({ text, display }: { readonly text: string; readonly display: boolean }) {
    const typeset = useCallback(
        (element: HTMLSpanElement | null) => {
            if (!element) {
                return;
            }
            let blocked = false;
            try {
                katex.render(text, element, {
                    displayMode: display,
                    trust: () => {
                        blocked = true;
                        return false;
                    },
                    maxSize: 10,
                    maxExpand: 500,
                    strict: "ignore",
                    throwOnError: true,
                });
            } catch {
                blocked = true;
            }
            if (blocked) {
                element.textContent = text;
            }
        },
        [text, display],
    );
    return <span ref={typeset} className="formula" data-source={text} />;
}
