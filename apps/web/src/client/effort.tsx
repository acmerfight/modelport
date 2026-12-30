import { ChevronDown } from "lucide-react";
import type { Effort, ModelDetails } from "../shared/contracts/api.ts";
import { zh } from "../shared/locale/zh.ts";

type Props = {
    readonly model: ModelDetails;
    readonly level: Effort | undefined;
    readonly locked: boolean;
    readonly onChange: (value: Effort | undefined) => void;
};

export function EffortPicker({ model, level, locked, onChange }: Props) {
    const current = level ?? model.default_effort;
    const label = current ? zh.effortLabels[current] : zh.defaultEffort;
    const levels = model.reasoning_efforts;
    const index = current ? levels.indexOf(current) : -1;
    const height = index < 0 ? 0 : (index + 1) / levels.length;
    return (
        <label className="effort" title={zh.effortTitle + " · " + label + (level ? "" : zh.defaultSuffix)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle fill="var(--sun)" cx="12" cy={13 - 6 * height} r={5 + height} />
                <path fill="var(--white)" d="M1 13q3-2 7-1t8 0q4-1 7 .5V24H1Z" />
                <path
                    fill="currentColor"
                    d="M1 14q3-2 7-1t8 0q4-1 7 .5l-.2 2q-3-1.5-7-.4t-8 0q-3.4-1-6.5.8Zm3 4q2-1 5-.2t6-.1q3-.9 5-.1l-.6 1.9q-2-.6-4.6.2t-6.4 0q-2.3-.6-4 .1Z"
                />
            </svg>
            <span>{zh.reasoning}</span>
            <b>{label}</b>
            <ChevronDown />
            <select
                value={current ?? ""}
                aria-label={zh.effortTitle}
                disabled={locked}
                onChange={(event) => onChange(levels.find((v) => v === event.target.value))}
            >
                {!model.default_effort && <option value="">{zh.defaultEffort}</option>}
                {levels.map((v) => (
                    <option key={v} value={v}>
                        {zh.effortLabels[v]} · {v}
                        {v === model.default_effort ? zh.defaultSuffix : ""}
                    </option>
                ))}
            </select>
        </label>
    );
}
