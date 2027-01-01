import { CSPProvider } from "@base-ui/react/csp-provider";
import { Select } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

type Option = {
    readonly value: string;
    readonly label: string;
    readonly icon?: ReactNode;
    readonly note?: string;
    readonly disabled?: boolean;
};
type Props = {
    readonly kind: "tool" | "model" | "effort";
    readonly name: string;
    readonly description?: string | undefined;
    readonly hint?: string;
    readonly value: string;
    readonly options: readonly Option[];
    readonly disabled: boolean;
    readonly onChange: (value: string) => void;
    readonly children: ReactNode;
};

export function Choice({ kind, name, description, hint, value, options, disabled, onChange, children }: Props) {
    return (
        <Select.Root
            modal={false}
            items={options}
            value={value}
            disabled={disabled}
            onValueChange={(next) => {
                if (next !== null && next !== value) {
                    onChange(next);
                }
            }}
        >
            <Select.Trigger className="choice" data-kind={kind} aria-label={name} aria-description={description}>
                <Select.Value>{children}</Select.Value>
                <ChevronDown />
            </Select.Trigger>
            <CSPProvider disableStyleElements>
                <Select.Positioner
                    className="choicePosition"
                    positionMethod="fixed"
                    side="top"
                    align={kind === "tool" ? "start" : "end"}
                    alignItemWithTrigger={false}
                    sideOffset={8}
                    collisionPadding={10}
                >
                    <Select.Popup className="choiceMenu" data-kind={kind}>
                        {hint && (
                            <p className="choiceHint" aria-hidden="true">
                                {hint}
                            </p>
                        )}
                        <Select.List className="choiceList" aria-label={name} aria-description={hint}>
                            {options.map((option) => (
                                <Select.Item
                                    key={option.value}
                                    className="choiceOption"
                                    value={option.value}
                                    label={option.label}
                                    disabled={option.disabled}
                                >
                                    {option.icon}
                                    <Select.ItemText>{option.label}</Select.ItemText>
                                    {option.note && <small>{option.note}</small>}
                                    <Select.ItemIndicator className="choiceCheck">
                                        <Check />
                                    </Select.ItemIndicator>
                                </Select.Item>
                            ))}
                        </Select.List>
                    </Select.Popup>
                </Select.Positioner>
            </CSPProvider>
        </Select.Root>
    );
}
