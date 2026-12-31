import { Search } from "lucide-react";
import { zh } from "../../shared/locale/zh.ts";
import type { ListState } from "../view-models/threads.ts";

type Props = ListState & {
    readonly find: (value: string) => void;
    readonly id: string;
    readonly locked: boolean;
    readonly navigate: (id: string) => void;
};
export function ThreadList({ list, listStatus, search, find, id, locked, navigate }: Props) {
    const term = search.trim();
    return (
        <>
            <label className="search">
                <Search aria-hidden="true" />
                <input
                    type="search"
                    maxLength={90}
                    aria-label={zh.find}
                    aria-description={zh.searchHint}
                    placeholder={zh.find}
                    value={search}
                    onChange={(e) => {
                        find(e.target.value);
                    }}
                />
            </label>
            <small>{zh.threads}</small>
            <nav>
                {(listStatus || !list.length) && (
                    <small role="status">{listStatus || (term ? zh.noMatch : zh.emptyHint)}</small>
                )}
                {!listStatus &&
                    list.map((t) => (
                        <button
                            type="button"
                            key={t.id}
                            disabled={locked || t.pending}
                            aria-current={id === t.id}
                            onClick={() => navigate(t.id)}
                        >
                            <span title={t.title}>{t.pending ? zh.generating(t.title) : t.title}</span>
                        </button>
                    ))}
            </nav>
        </>
    );
}
