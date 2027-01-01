import { CSPProvider } from "@base-ui/react/csp-provider";
import { Menu } from "@base-ui/react/menu";
import type { ReactNode, Ref } from "react";

type Item = {
    readonly label: string;
    readonly icon: ReactNode;
    readonly danger?: boolean;
    readonly disabled?: boolean;
    readonly run: () => void;
};
type Props = {
    readonly label: string;
    readonly className: string;
    readonly items: readonly Item[];
    readonly side?: "top" | "bottom";
    readonly align?: "start" | "end";
    readonly disabled?: boolean;
    readonly trigger?: Ref<HTMLButtonElement>;
    readonly children: ReactNode;
};
// 低频操作收进菜单，界面上只留一个入口。
export function ActionMenu({
    label,
    className,
    items,
    side = "bottom",
    align = "end",
    disabled,
    trigger,
    children,
}: Props) {
    return (
        <Menu.Root modal={false}>
            <Menu.Trigger ref={trigger} className={className} aria-label={label} title={label} disabled={disabled}>
                {children}
            </Menu.Trigger>
            <CSPProvider disableStyleElements>
                <Menu.Portal>
                    <Menu.Positioner
                        className="choicePosition"
                        positionMethod="fixed"
                        side={side}
                        align={align}
                        sideOffset={6}
                        collisionPadding={10}
                    >
                        <Menu.Popup className="choiceMenu actionMenu">
                            {items.map((item) => (
                                <Menu.Item
                                    key={item.label}
                                    className={item.danger ? "choiceOption danger" : "choiceOption"}
                                    disabled={item.disabled}
                                    onClick={item.run}
                                >
                                    {item.icon}
                                    {item.label}
                                </Menu.Item>
                            ))}
                        </Menu.Popup>
                    </Menu.Positioner>
                </Menu.Portal>
            </CSPProvider>
        </Menu.Root>
    );
}
