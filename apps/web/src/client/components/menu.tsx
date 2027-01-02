import { CSPProvider } from "@base-ui/react/csp-provider";
import { Menu } from "@base-ui/react/menu";
import { type ReactNode, useRef } from "react";

type Item = {
    readonly label: string;
    readonly icon: ReactNode;
    readonly danger?: boolean;
    readonly disabled?: boolean;
    // 执行后留在原处显示结果。名称会变，所以另给固定编号。
    readonly stay?: string;
    readonly run: () => void;
};
type Props = {
    readonly label: string;
    readonly className: string;
    readonly items: readonly Item[];
    readonly side?: "top" | "bottom";
    readonly align?: "start" | "end";
    readonly disabled?: boolean;
    readonly trigger?: (entry: HTMLButtonElement | null) => void;
    readonly onOpen?: () => void;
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
    onOpen,
    children,
}: Props) {
    const entry = useRef<HTMLButtonElement>(null);
    return (
        <Menu.Root modal={false} onOpenChange={(open) => open && onOpen?.()}>
            <Menu.Trigger
                ref={(node: HTMLButtonElement | null) => {
                    entry.current = node;
                    trigger?.(node);
                }}
                className={className}
                aria-label={label}
                title={label}
                disabled={disabled}
            >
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
                                    key={item.stay ?? item.label}
                                    closeOnClick={!item.stay}
                                    className={item.danger ? "choiceOption danger" : "choiceOption"}
                                    disabled={item.disabled}
                                    onClick={() => {
                                        // 菜单项随后卸载。先把焦点交还入口，接着打开的弹窗关闭时才能回到这里。
                                        if (!item.stay) {
                                            entry.current?.focus({ preventScroll: true });
                                        }
                                        item.run();
                                    }}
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
