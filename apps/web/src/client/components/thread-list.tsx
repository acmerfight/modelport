import { Search } from "lucide-react";
import { type KeyboardEvent, type RefObject, useRef, useState } from "react";
import { zh } from "../../shared/locale/zh.ts";
import type { ListState } from "../view-models/threads.ts";
import { findKeys } from "./navigation.ts";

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
        const links = [...(nav.current?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? [])];
        const index = links.findIndex((link) => link === document.activeElement);
        const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: links.length - 1 }[event.key];
        if (next !== undefined) {
            event.preventDefault();
            links[Math.min(links.length - 1, Math.max(0, next))]?.focus();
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
                    title={zh.find + " · " + findKeys}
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
                            <a
                                key={t.id}
                                href={t.blocked ? undefined : t.address}
                                aria-disabled={t.blocked}
                                tabIndex={t.id === stop ? 0 : -1}
                                aria-current={id === t.id ? "page" : undefined}
                                onFocus={() => setCursor(t.id)}
                                onClick={(event) => {
                                    // 按住修饰键时交给浏览器，在新标签页或窗口打开。
                                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                                        return;
                                    }
                                    event.preventDefault();
                                    if (!t.blocked) {
                                        navigate(t.id);
                                    }
                                }}
                            >
                                <span title={t.title}>{t.pending ? zh.generating(t.title) : t.title}</span>
                                {unread.has(t.id) && <i role="img" aria-label={zh.unread} title={zh.unread} />}
                            </a>
                        ))}
                    </section>
                ))}
            </nav>
        </>
    );
}
