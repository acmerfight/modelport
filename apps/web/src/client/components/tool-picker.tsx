import { ChevronDown, Compass, Globe, Image as ImageIcon, MessageCircle } from "lucide-react";
import { zh } from "../../shared/locale/zh.ts";
import type { ChatView } from "../view-models/chat.ts";

type Props = {
    readonly tool: ChatView["tool"];
    readonly tools: ChatView["tools"];
    readonly locked: boolean;
    readonly hasFiles: boolean;
    readonly unavailable: boolean;
    readonly onChange: (value: string) => void;
};
export function ToolPicker({ tool, tools, locked, hasFiles, unavailable, onChange }: Props) {
    const ModeIcon = { auto: Compass, search: Globe, image: ImageIcon, chat: MessageCircle }[tool];
    const autoTools = tool === "auto" && tools.visible;
    return tools.visible ? (
        <label
            className="toolMode"
            data-mode={tool}
            title={autoTools ? (hasFiles ? zh.privateHint : zh.toolHint) : zh.modes[tool]}
        >
            <ModeIcon size={17} />
            <span className="modeName">{zh.modes[tool]}</span>
            <span className="modeShort">{zh.shortModes[tool]}</span>
            <ChevronDown size={14} />
            <select
                aria-label={zh.tools}
                value={tool}
                disabled={locked}
                onChange={(e) => {
                    onChange(e.target.value);
                }}
            >
                <option value="auto">{zh.modes.auto}</option>
                {unavailable && (
                    <option value={tool} disabled>
                        {zh.modes[tool]}
                    </option>
                )}
                {tools.search && <option value="search">{zh.modes.search}</option>}
                {tools.image && <option value="image">{zh.modes.image}</option>}
                <option value="chat">{zh.modes.chat}</option>
            </select>
        </label>
    ) : null;
}
