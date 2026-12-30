import { Check, Copy } from "lucide-react";
import { createElement, useState } from "react";
import { zh } from "../../shared/locale/zh.ts";

export function CopyAction({
    label,
    read,
    compact,
}: {
    readonly label: string;
    readonly read: () => string;
    readonly compact?: boolean;
}) {
    const [state, setState] = useState<"ready" | "copied" | "failed">("ready");
    async function copy() {
        try {
            await navigator.clipboard.writeText(read());
            setState("copied");
        } catch {
            setState("failed");
        }
    }
    const title = state === "copied" ? zh.copied : label;
    return createElement(
        "button",
        {
            type: "button",
            className: compact && state !== "failed" ? "icon" : "copyAction",
            title,
            "aria-label": state === "failed" ? zh.copyFail : title,
            onClick: copy,
            onBlur: () => setState("ready"),
        },
        createElement(state === "copied" ? Check : Copy, { size: 16 }),
        state === "failed" ? zh.copyFail : compact ? null : title,
    );
}
