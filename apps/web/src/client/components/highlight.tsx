import type { RootContent } from "hast";
import { common, createLowlight } from "lowlight";
import { createElement, type ReactNode } from "react";

const grammar = createLowlight(common);

function token(node: RootContent, index: number): ReactNode {
    if (node.type === "text") {
        return node.value;
    }
    if (node.type !== "element") {
        return null;
    }
    const names = node.properties.className;
    return createElement(
        "span",
        { key: index, className: Array.isArray(names) ? names.join(" ") : undefined },
        node.children.map(token),
    );
}

export default function Highlight({ text, language }: { readonly text: string; readonly language: string }) {
    if (grammar.registered(language)) {
        try {
            return <code>{grammar.highlight(language, text).children.map(token)}</code>;
        } catch {
            return <code>{text}</code>;
        }
    }
    return <code>{text}</code>;
}
