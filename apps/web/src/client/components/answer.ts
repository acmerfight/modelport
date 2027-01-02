import remarkMath from "@ziloen/remark-math";
import { Square, SquareCheck } from "lucide-react";
import { createElement, Fragment, memo, type ReactNode, useDeferredValue, useRef } from "react";
import Markdown from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import remarkGfm from "remark-gfm";
import type {} from "remark-parse";
import remend, { isWithinCodeBlock } from "remend";
import { parseMarkdownIntoBlocks } from "streamdown/core";
import type { Plugin } from "unified";
import type { Citation, Source, Turn } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { sourceIdentity } from "../../shared/source.ts";
import { citationLinks } from "./citation-links.ts";
import { CodeBlock, InlineCode } from "./code-block.ts";
import { CopyAction } from "./copy.ts";

// 中文标点和量词不总有前导空格。价格的美元符号按普通文本解析，保留原始引用偏移。
const prices: Plugin<[string]> = function (source) {
    const price = /\$\d+(?:[.,]\d+)*(?=[。，、；！？：\p{Script=Han}])/uy;
    const extensions = this.data("micromarkExtensions") ?? [];
    extensions.push({
        text: {
            36: {
                tokenize(effects, ok, nok) {
                    const offset = this.now().offset;
                    return (code) => {
                        price.lastIndex = offset;
                        if (!price.test(source)) {
                            return nok(code);
                        }
                        effects.enter("data");
                        effects.consume(code);
                        effects.exit("data");
                        return ok;
                    };
                },
            },
        },
    });
    this.data("micromarkExtensions", extensions);
};

function cellText(cell: HTMLTableCellElement) {
    const copy = cell.cloneNode(true);
    if (copy instanceof HTMLElement) {
        for (const formula of copy.querySelectorAll<HTMLElement>(".formula")) {
            formula.replaceWith(formula.dataset["source"] ?? "");
        }
    }
    const text = (copy.textContent ?? "").replace(/[\t\r\n]+/g, " ").trim();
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
        { className: "tableScroll" },
        createElement("table", { ref }, children),
        createElement(CopyAction, { label: zh.copyTable, read, compact: true }),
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

// 整段对话按 Markdown 复制，方便存入笔记或转发。
export function copyConversation(title: string, turns: readonly Turn[]) {
    const parts = turns.map((turn) => {
        const files = turn.files?.length ? zh.attached(turn.files.map((file) => file.name)) : "";
        const answer = [copyAnswer(turn), turn.image ? zh.generated : ""];
        return [zh.speakers.question, turn.question, files, zh.speakers.answer, ...answer].filter(Boolean).join("\n\n");
    });
    return ["# " + title, ...parts].join("\n\n");
}

const plain = (address: string) => address.replace(/^https?:\/\//i, "").replace(/\/$/, "");

// 未核实的地址只显示为文字，不能点击，也不会加载图片。
function withAddress(label: ReactNode, href: string | undefined) {
    const url = href ? URL.parse(href) : null;
    if (!url || !["https:", "http:", "mailto:"].includes(url.protocol)) {
        return label;
    }
    // 路径末尾的斜杠可能影响打开结果，只省略纯域名后的斜杠。
    const address =
        url.protocol === "mailto:" ? url.pathname : url.href.replace(/^https:\/\//, "").replace(/^([^/]+)\/$/, "$1");
    if (typeof label === "string" && plain(label.trim()) === plain(address)) {
        return label;
    }
    return createElement(
        Fragment,
        null,
        label,
        createElement("span", { className: "address" }, zh.linkAddress(address)),
    );
}

type Preview = { readonly unfinished: boolean };
export function renderAnswer(
    answer: string,
    sources: readonly Source[] = [],
    citations: readonly Citation[] = [],
    references: readonly Source[] = [],
    preview?: Preview,
) {
    return createElement(
        Markdown,
        {
            skipHtml: true,
            remarkPlugins: [remarkGfm, remarkCjkFriendly, remarkMath, [prices, answer]],
            unwrapDisallowed: true,
            rehypePlugins: citations.length ? [citationLinks(answer, sources, citations)] : [],
            components: {
                pre: ({ node, children }) =>
                    createElement(CodeBlock, { node, unfinished: preview?.unfinished ?? false }, children),
                code: InlineCode,
                input: ({ checked }) =>
                    createElement(checked ? SquareCheck : Square, {
                        role: "img",
                        className: checked ? "taskMark done" : "taskMark",
                        "aria-label": checked ? zh.taskDone : zh.taskPending,
                    }),
                table: Table,
                img: ({ alt, src }) => (preview ? alt : withAddress(alt, src)),
                a: ({ href, children, node }) => {
                    const index = href ? sources.findIndex((s) => sourceIdentity(s.url) === sourceIdentity(href)) : -1;
                    const source =
                        sources[index] ??
                        references.find((s) => href && sourceIdentity(s.url) === sourceIdentity(href));
                    if (!source) {
                        // 预览时还没有来源列表，无法判断地址是否已核实，等完成后再补。
                        return preview ? children : withAddress(children, href);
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
                            className: index >= 0 && label === `[${index + 1}]` ? "citation" : undefined,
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
                "img",
                "p",
                "strong",
                "em",
                "ol",
                "li",
                "input",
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

// 表头到齐前还认不出表格，先不显示这一两行，免得露出竖线。
function withoutOpenTable(text: string) {
    const lines = text.trimEnd().split("\n");
    const start = lines.findLastIndex((line) => !line.trimStart().startsWith("|")) + 1;
    const [header, divider = "", ...rows] = lines.slice(start);
    const open = header !== undefined && !rows.length && /^[\s|:-]*$/.test(divider);
    return open ? lines.slice(0, start).join("\n") : text;
}

const Block = memo(function Block({ text, unfinished }: { readonly text: string; readonly unfinished: boolean }) {
    const openFence = unfinished && isWithinCodeBlock(text, text.length);
    const value =
        unfinished && !openFence && text.length <= 16384
            ? remend(withoutOpenTable(text), { linkMode: "text-only", htmlTags: false, cjkAutolinkBoundary: true })
            : text;
    // remend 补上的公式结束符只供解析，不能把半截 LaTeX 当成完整公式。
    const openMath = value.endsWith("$$") && !text.trimEnd().endsWith("$$");
    return renderAnswer(value, [], [], [], { unfinished: openFence || openMath });
});

// 分块只用于预览。最终引用位置相对于完整原文，不能用分块后的偏移量。
const LiveAnswer = memo(function LiveAnswer({ text }: { readonly text: string }) {
    const blocks = parseMarkdownIntoBlocks(text);
    let offset = 0;
    const preview: ReactNode[] = [];
    for (const [index, block] of blocks.entries()) {
        const start = offset;
        offset += block.length;
        const unfinished = index === blocks.length - 1;
        preview.push(createElement(Block, { key: start, text: block, unfinished }));
    }
    return preview;
});

export function StreamingAnswer({ text }: { readonly text: string }) {
    return createElement(LiveAnswer, { text: useDeferredValue(text) });
}
