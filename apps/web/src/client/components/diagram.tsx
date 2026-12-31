import { useCallback, useContext, useState } from "react";
import { zh } from "../../shared/locale/zh.ts";
import { CopyAction } from "./copy.ts";
import { DiagramRenderer, type Drawing } from "./utils/diagram-renderer.tsx";

type Preview = "loading" | "failed" | { readonly url: string; readonly width: number; readonly height: number };

export default function Diagram({ text }: { readonly text: string }) {
    const renderer = useContext(DiagramRenderer);
    const [preview, setPreview] = useState<Preview>("loading");
    const [source, setSource] = useState(false);
    const [zoomed, setZoomed] = useState(false);
    // 历史消息可能包含许多图，进入视口附近才调度绘制。SVG 只作为静态图片展示。
    const attach = useCallback(
        (node: HTMLDivElement | null) => {
            if (!node) {
                return;
            }
            if (!renderer) {
                setPreview("failed");
                return;
            }
            const controller = new AbortController();
            const { signal } = controller;
            let url: string | undefined;
            function show(drawing: Drawing | null) {
                if (signal.aborted) {
                    return;
                }
                if (!drawing) {
                    setPreview("failed");
                    return;
                }
                url = URL.createObjectURL(drawing.blob);
                setPreview({ url, width: drawing.width, height: drawing.height });
            }
            const cached = renderer.lookup(text, node.clientWidth - 32);
            const observer = new IntersectionObserver(
                (entries) => {
                    if (signal.aborted || !entries.some((entry) => entry.isIntersecting)) {
                        return;
                    }
                    observer.disconnect();
                    void renderer.render(text, node.clientWidth - 32, signal).then(show);
                },
                { rootMargin: "240px" },
            );
            if (cached) {
                show(cached);
            } else {
                observer.observe(node);
            }
            return () => {
                controller.abort();
                observer.disconnect();
                if (url) {
                    URL.revokeObjectURL(url);
                }
            };
        },
        [text, renderer],
    );
    return (
        <div className="diagram" ref={attach}>
            <div className="diagramHead">
                <span>
                    {preview === "loading" ? zh.diagramLoading : preview === "failed" ? zh.diagramFallback : zh.diagram}
                </span>
                {typeof preview === "object" && (
                    <button type="button" onClick={() => setSource((value) => !value)}>
                        {source ? zh.diagramPreview : zh.diagramSource}
                    </button>
                )}
                <CopyAction compact label={zh.copyDiagram} read={() => text} />
            </div>
            {source || preview === "failed" ? (
                <pre>
                    <code>{text}</code>
                </pre>
            ) : (
                typeof preview === "object" && (
                    <div className="diagramCanvas">
                        <button
                            type="button"
                            aria-label={zh.viewImage}
                            aria-pressed={zoomed}
                            onClick={() => setZoomed((value) => !value)}
                        >
                            <img
                                alt={zh.diagram}
                                src={preview.url}
                                width={zoomed ? Math.ceil(preview.width * 1.5) : preview.width}
                                height={zoomed ? Math.ceil(preview.height * 1.5) : preview.height}
                                onError={() => setPreview("failed")}
                            />
                        </button>
                    </div>
                )
            )}
        </div>
    );
}
