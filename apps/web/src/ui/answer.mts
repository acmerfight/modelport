import { createElement } from "react";
import Markdown from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";

export function renderAnswer(answer: string) {
    return createElement(
        Markdown,
        {
            skipHtml: true,
            remarkPlugins: [remarkCjkFriendly],
            unwrapDisallowed: true,
            allowedElements: [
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
