import type { Element, ElementContent, Root } from "hast";
import type { Citation, Source } from "../../shared/contracts/api.ts";
import { sourceIdentity } from "../../shared/source.ts";

function marker(source: Source, index: number): Element {
    return {
        type: "element",
        tagName: "a",
        properties: { href: source.url },
        children: [{ type: "text", value: `[${index + 1}]` }],
    };
}

// 只修改 Markdown 解析后的文本节点，避免向代码、链接地址或 HTML 拼接标记。
export function citationLinks(answer: string, sources: readonly Source[], citations: readonly Citation[]) {
    return () => (root: Root) => {
        const links = new Map<string, Array<readonly [number, number]>>();
        function collect(parent: Root | Element) {
            for (const node of parent.children) {
                if (node.type !== "element") {
                    continue;
                }
                const href = node.properties.href;
                if (node.tagName === "a" && typeof href === "string") {
                    const start = node.position?.start.offset;
                    const end = node.position?.end.offset;
                    if (start !== undefined && end !== undefined) {
                        const id = sourceIdentity(href);
                        const spans = links.get(id) ?? [];
                        spans.push([start, end]);
                        links.set(id, spans);
                    }
                } else {
                    collect(node);
                }
            }
        }
        collect(root);
        const pending = citations
            .filter((c) => {
                const source = sources[c.source];
                if (!source || c.start > c.end || c.end > answer.length) {
                    return false;
                }
                return !links.get(sourceIdentity(source.url))?.some(([start, end]) => c.start < end && c.end > start);
            })
            .sort((a, b) => a.end - b.end || a.source - b.source);
        let next = 0;
        function insert(parent: Element) {
            if (["a", "pre", "code"].includes(parent.tagName)) {
                return;
            }
            const content: ElementContent[] = [];
            for (const node of parent.children) {
                if (node.type === "element") {
                    insert(node);
                }
                const start = node.position?.start.offset;
                const end = node.position?.end.offset;
                if (node.type !== "text" || start === undefined || end === undefined) {
                    content.push(node);
                    continue;
                }
                let at = 0;
                // 实体、转义等会改变长度，无法准确定位时只保留来源列表。
                const literal = node.value === answer.slice(start, end);
                while (next < pending.length) {
                    const c = pending[next];
                    if (!c || c.end > end) {
                        break;
                    }
                    next++;
                    const source = sources[c.source];
                    if (!source || c.end < start || (!literal && c.end !== end && c.end !== start)) {
                        continue;
                    }
                    const stop = c.end === end ? node.value.length : c.end - start;
                    if (stop > at) {
                        content.push({ type: "text", value: node.value.slice(at, stop) });
                    }
                    content.push(marker(source, c.source));
                    at = stop;
                }
                if (at < node.value.length) {
                    content.push(at === 0 ? node : { type: "text", value: node.value.slice(at) });
                }
            }
            parent.children = content;
        }
        for (const node of root.children) {
            if (node.type === "element") {
                insert(node);
            }
        }
    };
}
