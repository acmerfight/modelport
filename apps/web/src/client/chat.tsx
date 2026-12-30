import { ArrowDown, PanelLeft, Plus, SquarePen, Trash2 } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { z } from "zod";
import { history, type Mode, type Turn } from "../shared/contracts/api.ts";
import { conversationTitle, zh } from "../shared/locale/zh.ts";
import { hasCode, notice, read, receive, request } from "./api.ts";
import { Brand, Logout, useBalance, useConfirmation, Warning } from "./common.tsx";
import { Composer, useComposer } from "./composer.tsx";
import { Matches } from "./matches.tsx";
import { Messages } from "./messages.tsx";
import { useModels } from "./model-picker.tsx";
import { ThreadList } from "./thread-list.tsx";
import { useTranscript } from "./use-transcript.ts";

const compact = matchMedia("(max-width: 760px)");
export function warnBeforeLeaving(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
}
export function Chat({ name, label }: { name: string; label: string }) {
    // 当前历史项只保存账号和对话编号，刷新时仍由服务端重新鉴权。
    const [resume] = useState(() => {
        const state = z.object({ account: z.literal(name), chat: z.uuid() }).safeParse(window.history.state);
        return state.success ? state.data.chat : undefined;
    });
    const [id, select] = useState<string>(() => crypto.randomUUID());
    const [rows, save] = useState<Turn[]>([]);
    const [pending, preview] = useState<Turn>(),
        [busy, setBusy] = useState(Boolean(resume)),
        [error, fail] = useState(""),
        [menu, toggle] = useState(false),
        [version, refresh] = useState(0);
    const [search, find] = useState("");
    const [activity, showActivity] = useState("");
    const panelButton = useRef<HTMLButtonElement>(null),
        closeButton = useRef<HTMLButtonElement>(null);
    const first = rows[0] ?? pending;
    const title = first ? conversationTitle(first.question, first.files?.[0]?.name) : undefined;
    const term = search.trim();
    const models = useModels(name, rows.at(-1)?.model ?? undefined, fail);
    const { away, match, locate, log, content, empty, position, latest, seekTo } = useTranscript(rows, pending);
    const { selected, level, modelError, preferenceError } = models;
    const composer = useComposer(models, rows, empty, fail);
    const {
        active,
        text,
        write,
        draft,
        attach,
        tool,
        tools,
        chooseTool,
        intent,
        chooseIntent,
        processing,
        files,
        field,
        unavailable,
        question,
        needsPhoto,
        fileOnly,
        tooLong,
        add,
    } = composer;
    const [recovery, recover] = useState<"changed" | { question: string; draft: typeof draft; mode: Mode }>();

    const balance = useBalance(name, "/usage", version);
    const { confirm, dialog } = useConfirmation();
    const drawer = menu && compact.matches;
    const locked = busy || Boolean(pending) || Boolean(processing);
    const restoreChat = useEffectEvent(() => {
        if (resume) {
            void open(resume);
        }
    });
    useEffect(() => {
        restoreChat();
    }, []);
    const saved = rows.length > 0;
    useEffect(() => {
        if (!busy) {
            window.history.replaceState(saved ? { account: name, chat: id } : null, "");
        }
    }, [busy, saved, name, id]);
    const dirty = Boolean(text.trim() || files.length || pending || processing);
    const ready = Boolean(
        selected &&
            !unavailable &&
            !balance.inactive &&
            !recovery &&
            !locked &&
            rows.length < 100 &&
            !tooLong &&
            !needsPhoto &&
            (text.trim() || fileOnly || intent?.kind === "inspire"),
    );
    useEffect(() => {
        if (dirty) {
            window.addEventListener("beforeunload", warnBeforeLeaving);
        }
        return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
    }, [dirty]);
    useEffect(() => {
        const restore = () => toggle(false);
        compact.addEventListener("change", restore);
        return () => {
            compact.removeEventListener("change", restore);
            active.current?.abort();
        };
    }, [active]);
    useEffect(() => {
        if (!drawer || dialog) {
            return;
        }
        closeButton.current?.focus();
        function closeOnEscape(event: KeyboardEvent) {
            if (event.key === "Escape") {
                toggle(false);
            }
        }
        document.addEventListener("keydown", closeOnEscape);
        return () => {
            document.removeEventListener("keydown", closeOnEscape);
            panelButton.current?.focus();
        };
    }, [drawer, dialog]);
    function reset(next: string, data: Turn[], keepDraft = next === id) {
        const seek = seekTo(data, term);
        select(next);
        save(data);
        preview(undefined);
        recover(undefined);
        if (!keepDraft) {
            chooseTool("auto");
            chooseIntent(undefined);
            write("");
            attach([]);
        }
        fail("");
        toggle(false);
        if (!seek && !compact.matches) {
            field.current?.focus();
        }
    }
    function beforeExit(leave: () => void) {
        const exit = () => models.afterSave(leave);
        if (!dirty) {
            exit();
            return;
        }
        if (drawer) {
            toggle(false);
        }
        confirm({
            title: zh.signout,
            detail: pending ? zh.exitPending : zh.exitDraft,
            cancel: pending ? zh.continueReply : zh.continueChat,
            action: zh.signout,
            destructive: true,
            apply: exit,
        });
    }
    function navigate(target?: string) {
        const apply = () => {
            if (target) {
                void open(target);
            } else {
                reset(crypto.randomUUID(), []);
                find("");
            }
        };
        if (target !== id && (text.trim() || files.length)) {
            confirm({
                title: zh.leave,
                detail: zh.discard,
                cancel: zh.continueChat,
                action: zh.leave,
                destructive: true,
                apply,
            });
        } else {
            apply();
        }
    }
    async function open(target: string, remove = false) {
        if (active.current) {
            return;
        }
        const c = new AbortController();
        const syncing = !remove && recovery && target === id;
        active.current = c;
        setBusy(true);
        try {
            if (remove) {
                await request(name, "/chats/" + target, undefined, c.signal, { remove: true });
                reset(crypto.randomUUID(), []);
                refresh((x) => x + 1);
            } else {
                const turns = await read(name, "/chats/" + target, history, c.signal);
                // 只有首轮的对话编号由本页独占。后续轮次可能来自其他设备，不能清空本地草稿。
                const restored =
                    !saved &&
                    recovery &&
                    recovery !== "changed" &&
                    recovery.draft === draft &&
                    recovery.mode === tool &&
                    recovery.question === question &&
                    turns[0]?.question === question;
                reset(target, turns, target === id && !restored);
                if (syncing && turns.length === rows.length) {
                    fail(zh.noNewReply);
                }
            }
        } catch (e) {
            if (syncing && hasCode(e, "missing")) {
                // 首轮尚未落库也会返回 404。保留对话编号，让服务端仍能拦截重复提交。
                reset(saved ? crypto.randomUUID() : id, [], true);
                fail(saved ? zh.deletedDraft : zh.noNewReply);
            } else {
                fail(notice(e));
            }
        } finally {
            if (syncing && !c.signal.aborted) {
                refresh((x) => x + 1);
            }
            active.current = null;
            setBusy(false);
        }
    }
    async function ask() {
        if (!ready || active.current) {
            return;
        }
        const c = new AbortController();
        active.current = c;
        const attempt = { id, revision: rows.length, request_id: crypto.randomUUID() };
        let answer = "";
        const base = {
            seq: rows.length,
            question,
            model: selected,
            files: files.map(({ name, kind }) => ({ name, kind })),
        };
        fail("");
        write("");
        latest();
        preview({ ...base, answer });
        try {
            const result = await receive(
                name,
                attempt.request_id,
                {
                    id,
                    revision: attempt.revision,
                    mode: tool,
                    text: question,
                    model: selected,
                    reasoning_effort: level,
                    files,
                },
                c.signal,
                (v) => {
                    showActivity("");
                    answer += v;
                    preview({ ...base, answer });
                },
                (value) => showActivity(value === "searching" ? zh.webSearching : zh.drawing),
            );
            save((prev) => [...prev, { ...base, answer, ...result }]);
            chooseTool("auto");
            chooseIntent(undefined);
            attach([]);
        } catch (e) {
            write(text);
            if (c.signal.reason === "stop") {
                try {
                    await request(name, "/chats/cancel", attempt, AbortSignal.timeout(5000));
                    fail(zh.stopped);
                } catch {
                    recover({ question, draft, mode: tool });
                }
            } else if (hasCode(e, "changed")) {
                recover("changed");
            } else if (hasCode(e, "interrupted") || hasCode(e, "unavailable")) {
                recover({ question, draft, mode: tool });
            } else if (!c.signal.aborted) {
                fail(notice(e, tool));
            }
        } finally {
            active.current = null;
            preview(undefined);
            showActivity("");
            refresh((x) => x + 1);
            field.current?.focus();
        }
    }
    const split = menu ? "chat expanded" : "chat";
    return (
        <div className={empty ? split + " empty" : split}>
            {drawer && (
                <button
                    type="button"
                    tabIndex={-1}
                    className="backdrop"
                    aria-label={zh.cancel}
                    onClick={() => toggle(false)}
                />
            )}
            <aside id="conversations" aria-label={zh.menu}>
                <div className="sideTop">
                    <Brand />
                    <button
                        type="button"
                        className="icon"
                        ref={closeButton}
                        aria-label={zh.hide}
                        title={zh.hide}
                        onClick={() => toggle((x) => !x)}
                    >
                        <PanelLeft />
                    </button>
                </div>
                <button type="button" className="new" disabled={locked} onClick={() => navigate()}>
                    <SquarePen />
                    {zh.newChat}
                </button>
                <ThreadList
                    name={name}
                    version={version}
                    search={search}
                    find={(value) => {
                        find(value);
                        locate(undefined);
                    }}
                    id={id}
                    locked={locked}
                    navigate={navigate}
                />
                {balance.panel}
                <Logout name={name} label={label} beforeExit={beforeExit} dirty={dirty} />
            </aside>
            <main inert={drawer}>
                <header className="row">
                    <button
                        className="icon sideToggle"
                        ref={panelButton}
                        aria-controls="conversations"
                        aria-expanded={drawer}
                        type="button"
                        aria-label={zh.menu}
                        title={zh.menu}
                        onClick={() => toggle((x) => !x)}
                    >
                        <PanelLeft />
                    </button>
                    {match ? (
                        <Matches log={log} selection={match} select={locate} />
                    ) : (
                        <>
                            {empty ? <Brand /> : <strong>{title ?? zh.newChat}</strong>}
                            {rows.length > 0 && (
                                <button
                                    type="button"
                                    className="icon danger"
                                    aria-label={zh.remove}
                                    title={zh.remove}
                                    disabled={locked}
                                    onClick={() => {
                                        confirm({
                                            title: zh.remove,
                                            detail: zh.confirmDelete(title),
                                            action: zh.confirmRemove,
                                            destructive: true,
                                            apply: () => void open(id, true),
                                        });
                                    }}
                                >
                                    <Trash2 />
                                </button>
                            )}
                            <button
                                type="button"
                                className="icon mobile"
                                disabled={locked}
                                title={zh.newChat}
                                aria-label={zh.newChat}
                                onClick={() => navigate()}
                            >
                                <Plus />
                            </button>
                        </>
                    )}
                </header>
                <div className="scroll" ref={log} onScroll={position}>
                    {!empty && (
                        <div className="content" role="log" ref={content}>
                            {rows.map((turn) => (
                                <Messages
                                    name={name}
                                    key={id + "-" + turn.seq}
                                    turn={turn}
                                    onUse={turn.image && !locked ? add : undefined}
                                    canEdit={Boolean(turn.image && tools?.includes("image_generation"))}
                                />
                            ))}
                            {pending && <Messages name={name} activity={activity} turn={pending} streaming />}
                        </div>
                    )}
                </div>
                <section className="compose" aria-label={zh.newChat}>
                    {!empty && away && (
                        <button
                            className="latest"
                            type="button"
                            aria-label={zh.latest}
                            title={zh.latest}
                            onClick={latest}
                        >
                            <ArrowDown />
                            <span>{zh.latest}</span>
                        </button>
                    )}
                    {empty && (
                        <div className="greeting">
                            <h1>{busy ? zh.wait : zh.helloTitle}</h1>
                        </div>
                    )}
                    {balance.inactive && (
                        <div className="error limit" role="status">
                            <span>{balance.error ? zh.refreshFailed : balance.inactive + "，" + zh.help}</span>
                            <button type="button" disabled={balance.busy} onClick={balance.reload}>
                                {balance.busy ? zh.updating : zh.refresh}
                            </button>
                        </div>
                    )}
                    {recovery && (
                        <div className="error limit" role="alert">
                            <span>{recovery === "changed" ? zh.changedDraft : zh.uncertainReply}</span>
                            <button type="button" disabled={locked} onClick={() => void open(id)}>
                                {busy ? zh.updating : zh.syncChat}
                            </button>
                        </div>
                    )}
                    <Warning
                        message={
                            tooLong
                                ? zh.fullDraft
                                : error ||
                                  (!balance.inactive && modelError) ||
                                  (unavailable && zh.unavailableMode) ||
                                  preferenceError ||
                                  (rows.length >= 100 ? zh.tooLong : "")
                        }
                    />
                    <Composer
                        state={composer}
                        ask={ask}
                        pending={Boolean(pending)}
                        empty={empty}
                        busy={busy}
                        locked={locked}
                        ready={ready}
                    />
                </section>
                <small className="disclaimer">{zh.disclaimer}</small>
            </main>
            {dialog}
        </div>
    );
}
