import { useId } from "react";

import type { Effort, ModelDetails } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";

import { Choice } from "./choice.tsx";

type Props = {
    readonly model: ModelDetails;
    readonly level: Effort | undefined;
    readonly locked: boolean;
    readonly onChange: (value: string) => void;
};

export function EffortPicker({ model, level, locked, onChange }: Props) {
    const horizon = useId();
    const current = level ?? model.default_effort;
    const label = current ? zh.effortLabels[current] : zh.defaultEffort;
    const levels = model.reasoning_efforts;
    const index = current ? levels.indexOf(current) : -1;
    const height = index < 0 ? 0 : (index + 1) / levels.length;
    const options = levels.map((v) => ({
        value: v,
        label: zh.effortLabels[v],
        note: v === model.default_effort ? zh.defaultEffort : "",
    }));
    return (
        <Choice
            kind="effort"
            name={zh.effortTitle}
            hint={zh.effortHint}
            value={current ?? ""}
            options={model.default_effort ? options : [{ value: "", label: zh.defaultEffort }, ...options]}
            disabled={locked}
            onChange={onChange}
        >
            <svg viewBox="0 0 24 24" aria-hidden="true">
                <clipPath id={horizon}>
                    <path d="M0 0h24v14H0Z" />
                </clipPath>
                <circle fill="var(--sun)" cx="12" cy={13 - 6 * height} r={5 + height} clipPath={`url(#${horizon})`} />
                <path
                    fill="currentColor"
                    d="M1 14q3-2 7-1t8 0q4-1 7 .5l-.2 2q-3-1.5-7-.4t-8 0q-3.4-1-6.5.8Zm3 4q2-1 5-.2t6-.1q3-.9 5-.1l-.6 1.9q-2-.6-4.6.2t-6.4 0q-2.3-.6-4 .1Z"
                />
            </svg>
            <span>{label}</span>
        </Choice>
    );
}
