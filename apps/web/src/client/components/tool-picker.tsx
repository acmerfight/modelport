import { Compass, Globe, Image as ImageIcon, MessageCircle } from "lucide-react";
import { zh } from "../../shared/locale/zh.ts";
import type { ChatView } from "../view-models/chat.ts";
import { Choice } from "./choice.tsx";

type Props = {
    readonly autoTools: boolean;
    readonly tool: ChatView["tool"];
    readonly tools: ChatView["tools"];
    readonly locked: boolean;
    readonly hasFiles: boolean;
    readonly unavailable: boolean;
    readonly onChange: (value: string) => void;
};

const icons = { auto: Compass, search: Globe, image: ImageIcon, chat: MessageCircle };
const modes = ["auto", "search", "image", "chat"] as const;

export function ToolPicker({ autoTools, tool, tools, locked, hasFiles, unavailable, onChange }: Props) {
    if (!tools.visible) {
        return null;
    }
    // 有附件时自动工具不生效，实际效果就是仅对话。直接显示结果，不再出现含义不明的档位。
    const shown = tool === "auto" && hasFiles ? "chat" : tool;
    const Icon = icons[shown];
    const options = modes
        .filter((mode) =>
            mode === "chat" ? !hasFiles || mode === tool : mode === "auto" || mode === tool || tools[mode],
        )
        .filter((mode) => !(mode === "auto" && hasFiles && tool === "chat"))
        .map((mode) => {
            const label = mode === "auto" && hasFiles ? "chat" : mode;
            const ModeIcon = icons[label];
            return {
                value: mode,
                label: zh.modes[label],
                icon: <ModeIcon />,
                disabled: mode === tool && unavailable,
            };
        });
    return (
        <Choice
            kind="tool"
            name={zh.tools}
            description={autoTools ? (hasFiles ? zh.privateHint : zh.toolHint) : zh.modes[tool]}
            value={tool}
            options={options}
            disabled={locked}
            onChange={onChange}
        >
            <Icon />
            <span className="fullLabel">{shown === "auto" ? zh.autoTools : zh.modes[shown]}</span>
            <span className="shortLabel">{zh.shortModes[shown]}</span>
        </Choice>
    );
}
