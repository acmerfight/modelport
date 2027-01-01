import { createElement, lazy, type ReactNode, Suspense } from "react";
import type { ExtraProps } from "react-markdown";
import { zh } from "../../shared/locale/zh.ts";
import { CopyAction } from "./copy.ts";

const Diagram = lazy(() => import("./diagram.tsx").catch(() => ({ default: Plain })));
const Highlight = lazy(() => import("./highlight.tsx").catch(() => ({ default: Plain })));
const Formula = lazy(() => import("./formula.tsx").catch(() => ({ default: Plain })));

function Plain({ text }: { readonly text: string }) {
    return createElement("code", null, text);
}

function waiting(label: string) {
    return createElement("span", { className: "rendering" }, label);
}

function MathText({ text, display }: { readonly text: string; readonly display: boolean }) {
    const fallback = createElement(Plain, { text });
    if (text.length > 4096) {
        return fallback;
    }
    return createElement(
        Suspense,
        { fallback: display ? waiting(zh.formulaLoading) : fallback },
        createElement(Formula, { text, display }),
    );
}

export function InlineCode({
    className,
    children,
}: {
    readonly className?: string | undefined;
    readonly children?: ReactNode;
}) {
    if (className?.split(" ").includes("math-inline") && typeof children === "string") {
        return createElement(MathText, { text: children, display: false });
    }
    return createElement("code", null, children);
}

export function CodeBlock({
    node,
    children,
    unfinished,
}: ExtraProps & { readonly children?: ReactNode; readonly unfinished: boolean }) {
    const code = node?.children[0];
    if (code?.type !== "element" || code.tagName !== "code") {
        return createElement("pre", null, children);
    }
    const literal = code.children[0];
    const text = literal?.type === "text" ? literal.value : "";
    const classes = code.properties.className;
    const tag = Array.isArray(classes)
        ? classes.find((name) => typeof name === "string" && name.startsWith("language-"))
        : undefined;
    const language = typeof tag === "string" ? tag.slice(9).toLowerCase() : "";
    if (language === "math") {
        return createElement(
            "div",
            { className: "equation" },
            unfinished ? waiting(zh.formulaLoading) : createElement(MathText, { text, display: true }),
        );
    }
    const plain = createElement(Plain, { text });
    if (language === "mermaid") {
        const fallback = waiting(zh.diagramLoading);
        if (unfinished) {
            return fallback;
        }
        return createElement(Suspense, { fallback }, createElement(Diagram, { key: text, text }));
    }
    const content =
        !unfinished && language && text.length <= 16000
            ? createElement(Suspense, { fallback: plain }, createElement(Highlight, { text, language }))
            : plain;
    return createElement(
        "div",
        { className: "codeBlock" },
        createElement("pre", { tabIndex: 0 }, content),
        createElement(CopyAction, { label: zh.copyCode, read: () => text, compact: true }),
    );
}
