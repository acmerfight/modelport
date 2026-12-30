import { createElement } from "react";
import Markdown from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import type { Source } from "../contracts/api.mts";
export function renderAnswer(answer: string, sources: readonly Source[] = []) {
    return createElement(
        Markdown,
        {
            skipHtml: true,
            remarkPlugins: [remarkCjkFriendly],
            unwrapDisallowed: true,
            components: {
                a: ({ href, children }) => {
                    const source = sources.find((s) => s.url === href);
                    if (!source) {
                        return children;
                    }
                    return createElement(
                        "a",
                        { href: source.url, target: "_blank", rel: "noopener noreferrer", title: source.title },
                        new URL(source.url).hostname,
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
                "br",
                "hr",
            ],
        },
        answer,
    );
}
