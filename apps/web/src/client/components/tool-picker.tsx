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
    const Icon = icons[tool];
    const options = modes
        .filter((mode) => mode === "auto" || mode === "chat" || mode === tool || tools[mode])
        .map((mode) => {
            const ModeIcon = icons[mode];
            return {
                value: mode,
                label: mode === "auto" && hasFiles ? zh.manualTools : zh.modes[mode],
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
            <span className="fullLabel">{autoTools && hasFiles ? zh.manualTools : zh.modes[tool]}</span>
            <span className="shortLabel">{autoTools && hasFiles ? zh.manualTools : zh.shortModes[tool]}</span>
        </Choice>
    );
}
