import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { threads } from "../shared/contracts/api.ts";
import { zh } from "../shared/locale/zh.ts";
import { notice, read } from "./api.ts";

type Props = {
    name: string;
    version: number;
    search: string;
    find: (value: string) => void;
    id: string;
    locked: boolean;
    navigate: (id: string) => void;
};
export function ThreadList({ name, version, search, find, id, locked, navigate }: Props) {
    const term = search.trim();
    const [list, setList] = useState<z.infer<typeof threads>>([]);
    const [listStatus, report] = useState("");
    const query = (term ? "/chats/search" : "/chats") + "?revision=" + version;
    useEffect(() => {
        const c = new AbortController();
        const load = () => {
            void read(name, query, threads, c.signal, term ? { q: term } : undefined)
                .then((data) => {
                    if (!c.signal.aborted) {
                        setList(data);
                        report("");
                    }
                })
                .catch((e) => {
                    if (!c.signal.aborted) {
                        report(notice(e));
                    }
                });
        };
        report(term ? zh.searching : zh.wait);
        const timer = term ? setTimeout(load, 250) : undefined;
        if (!term) {
            load();
        }
        return () => {
            clearTimeout(timer);
            c.abort();
        };
    }, [name, query, term]);
    return (
        <>
            <div className="search">
                <Search />
                <input
                    type="search"
                    maxLength={90}
                    aria-label={zh.find}
                    placeholder={zh.searchHint}
                    value={search}
                    onChange={(e) => {
                        find(e.target.value);
                    }}
                />
            </div>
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
                            disabled={locked}
                            aria-current={id === t.id}
                            onClick={() => navigate(t.id)}
                        >
                            <span title={t.title}>{t.title}</span>
                        </button>
                    ))}
            </nav>
        </>
    );
}
