import { createElement, type ReactNode, useRef } from "react";
import Markdown from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import remarkGfm from "remark-gfm";
import type { Citation, Source, Turn } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { sourceIdentity } from "../../shared/source.ts";
import { citationLinks } from "./citation-links.ts";
import { CopyAction } from "./copy.ts";

function cellText(cell: HTMLTableCellElement) {
    const text = cell.textContent.replace(/[\t\r\n]+/g, " ").trim();
    // 表格按纯文本粘贴，避免把模型返回的单元格当成公式执行。
    if (/^[=+@-]/.test(text.normalize("NFKC")) && !/^[+-]?\d+(?:\.\d+)?$/.test(text)) {
        return "'" + text;
    }
    return text;
}

function Table({ children }: { readonly children?: ReactNode }) {
    const ref = useRef<HTMLTableElement>(null);
    function read() {
        return Array.from(ref.current?.rows ?? [], (row) => Array.from(row.cells, cellText).join("\t")).join("\n");
    }
    return createElement(
        "div",
        { className: "answerBlock" },
        createElement("div", { className: "tableScroll" }, createElement("table", { ref }, children)),
        createElement(CopyAction, { label: zh.copyTable, read }),
    );
}

function Code({ children }: { readonly children?: ReactNode }) {
    const ref = useRef<HTMLPreElement>(null);
    return createElement(
        "div",
        { className: "answerBlock" },
        createElement("pre", { ref }, children),
        createElement(CopyAction, { label: zh.copyCode, read: () => ref.current?.textContent ?? "" }),
    );
}

export function copyAnswer(turn: Turn) {
    const lines = [turn.answer];
    for (const [label, links] of [
        [zh.sources, turn.sources],
        [zh.references, turn.references],
    ] as const) {
        if (links?.length) {
            lines.push(
                "",
                label,
                ...links.map((s, index) => (label === zh.sources ? `[${index + 1}] ${s.url}` : `- ${s.url}`)),
            );
        }
    }
    return lines.join("\n");
}
export function renderAnswer(
    answer: string,
    sources: readonly Source[] = [],
    citations: readonly Citation[] = [],
    references: readonly Source[] = [],
) {
    return createElement(
        Markdown,
        {
            skipHtml: true,
            remarkPlugins: [remarkGfm, remarkCjkFriendly],
            unwrapDisallowed: true,
            rehypePlugins: citations.length ? [citationLinks(answer, sources, citations)] : [],
            components: {
                pre: Code,
                table: Table,
                a: ({ href, children, node }) => {
                    const index = href ? sources.findIndex((s) => sourceIdentity(s.url) === sourceIdentity(href)) : -1;
                    const source =
                        sources[index] ??
                        references.find((s) => href && sourceIdentity(s.url) === sourceIdentity(href));
                    if (!source) {
                        return children;
                    }
                    const host = new URL(source.url).hostname;
                    // 保留正文里的地名等语义，域名式脚注按实际来源编号，避免把链接文字误当成目标地址。
                    let label = children;
                    if (
                        index >= 0 &&
                        typeof children === "string" &&
                        /^(?:https?:\/\/|[\w-]+\.[\w.-]+(?:\/|$))/i.test(children.trim())
                    ) {
                        const start = node?.position?.start.offset;
                        const end = node?.position?.end.offset;
                        const pair = start && end ? answer.charAt(start - 1) + answer.charAt(end) : "";
                        label = pair === "()" || pair === "（）" ? String(index + 1) : `[${index + 1}]`;
                    }
                    return createElement(
                        "a",
                        {
                            href: source.url,
                            target: "_blank",
                            rel: "noopener noreferrer",
                            title: source.title ? host + " · " + source.title : host,
                        },
                        label || host,
                    );
                },
            },
            allowedElements: [
                "a",
                "p",
                "strong",
                "em",
                "ol",
                "li",
                "ul",
                "pre",
                "code",
                "h1",
                "h2",
                "h3",
                "h4",
                "h5",
                "h6",
                "blockquote",
                "table",
                "thead",
                "tbody",
                "tr",
                "th",
                "td",
                "del",
                "br",
                "hr",
            ],
        },
        answer,
    );
}
