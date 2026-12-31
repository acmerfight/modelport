import mermaid from "mermaid";

mermaid.initialize({
    securityLevel: "stricter",
    startOnLoad: false,
    imageLabels: false,
    theme: "neutral",
    flowchart: { nodeSpacing: 32, rankSpacing: 36 },
    limits: { maxSourceLength: 20000, maxEdges: 300, maxNodes: 300, maxDepth: 32, maxOutputLength: 2000000 },
});

self.onmessage = async ({ data }: MessageEvent<unknown>) => {
    try {
        const result =
            Array.isArray(data) && typeof data[0] === "string" && typeof data[1] === "number"
                ? await mermaid.render("diagram", data[0], { availableWidth: data[1] })
                : null;
        self.postMessage(result ? [result.svg, result.width, result.height] : null);
    } catch {
        self.postMessage(null);
    }
};
