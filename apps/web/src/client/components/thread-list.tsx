import { Search } from "lucide-react";
import { type KeyboardEvent, type RefObject, useRef, useState } from "react";
import { zh } from "../../shared/locale/zh.ts";
import type { ListState } from "../view-models/threads.ts";

type Props = ListState & {
    readonly find: (value: string) => void;
    readonly field: RefObject<HTMLInputElement | null>;
    readonly id: string;
    readonly navigate: (id: string) => void;
};
export function ThreadList({ groups, listStatus, unread, search, find, field, id, navigate }: Props) {
    const nav = useRef<HTMLElement>(null);
    const [cursor, setCursor] = useState<string>();
    const term = search.trim();
    const open = groups.flatMap((group) => group.items).filter((item) => !item.blocked);
    // 整个列表只占一个 Tab 停靠点，方向键在对话间移动。
    const stop = [cursor, id].find((key) => open.some((item) => item.id === key)) ?? open[0]?.id;
    function move(event: KeyboardEvent) {
        const buttons = [...(nav.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])];
        const index = buttons.findIndex((button) => button === document.activeElement);
        const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1 }[event.key];
        if (next !== undefined) {
            event.preventDefault();
            buttons[Math.min(buttons.length - 1, Math.max(0, next))]?.focus();
        }
    }
    return (
        <>
            <label className="search">
                <Search aria-hidden="true" />
                <input
                    ref={field}
                    type="search"
                    maxLength={90}
                    aria-label={zh.find}
                    aria-description={zh.searchHint}
                    aria-keyshortcuts="Control+K Meta+K"
                    title={zh.find + " · Ctrl / ⌘ K"}
                    placeholder={zh.find}
                    value={search}
                    onChange={(e) => {
                        find(e.target.value);
                    }}
                />
            </label>
            <nav ref={nav} aria-label={zh.threads} onKeyDown={move}>
                {(listStatus || !groups.length) && (
                    <small role="status">{listStatus || (term ? zh.noMatch : zh.emptyHint)}</small>
                )}
                {groups.map((group) => (
                    <section key={group.label} aria-label={group.label}>
                        <small aria-hidden="true">{group.label}</small>
                        {group.items.map((t) => (
                            <button
                                type="button"
                                key={t.id}
                                disabled={t.blocked}
                                tabIndex={t.id === stop ? 0 : -1}
                                aria-current={id === t.id}
                                onFocus={() => setCursor(t.id)}
                                onClick={() => navigate(t.id)}
                            >
                                <span title={t.title}>{t.pending ? zh.generating(t.title) : t.title}</span>
                                {unread.has(t.id) && <i role="img" aria-label={zh.unread} title={zh.unread} />}
                            </button>
                        ))}
                    </section>
                ))}
            </nav>
        </>
    );
}
