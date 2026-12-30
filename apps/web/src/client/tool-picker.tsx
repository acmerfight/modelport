import { ChevronDown, Compass, Globe, Image as ImageIcon, MessageCircle } from "lucide-react";
import { type Mode, type ModelDetails, mode } from "../shared/contracts/api.ts";
import { zh } from "../shared/locale/zh.ts";

type Props = {
    tool: Mode;
    tools: ModelDetails["hosted_tools"];
    locked: boolean;
    hasFiles: boolean;
    unavailable: boolean;
    onChange: (value: Mode) => void;
};
export function ToolPicker({ tool, tools, locked, hasFiles, unavailable, onChange }: Props) {
    const ModeIcon = { auto: Compass, search: Globe, image: ImageIcon, chat: MessageCircle }[tool];
    const autoTools = tool === "auto" && Boolean(tools?.length);
    return tools?.length || unavailable ? (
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
                    onChange(mode.parse(e.target.value));
                }}
            >
                <option value="auto">{zh.modes.auto}</option>
                {unavailable && (
                    <option value={tool} disabled>
                        {zh.modes[tool]}
                    </option>
                )}
                {tools?.includes("web_search") && <option value="search">{zh.modes.search}</option>}
                {tools?.includes("image_generation") && <option value="image">{zh.modes.image}</option>}
                <option value="chat">{zh.modes.chat}</option>
            </select>
        </label>
    ) : null;
}
