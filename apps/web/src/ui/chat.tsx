import {
    ArrowDown,
    ArrowUp,
    ChevronDown,
    Compass,
    Globe,
    Image as ImageIcon,
    LoaderCircle,
    MessageCircle,
    PanelLeft,
    Paperclip,
    Plus,
    Search,
    Square,
    SquarePen,
    Trash2,
    X,
} from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import {
    type Attachment,
    attachments,
    catalogResponse,
    history,
    type Mode,
    type ModelDetails,
    messageLimit,
    mode,
    type Preference,
    type Turn,
    threads,
} from "../contracts/api.mts";
import { conversationTitle, zh } from "../locale/zh.mts";
import { hasCode, notice, read, receive, request } from "./api.mts";
import { Brand, Logout, modelLabel, useBalance, useConfirmation, Warning } from "./common.tsx";
import { EffortPicker } from "./effort.tsx";
import { Matches, type ReadingMatch } from "./matches.tsx";
import { accepted, mediaMessage, prepare } from "./media.mts";
import { FileChip, type ImageChoice, Messages } from "./messages.tsx";

const compact = matchMedia("(max-width: 760px)");
const suggestions = [
    { kind: "write", title: zh.compose, prompt: zh.writePrompt, hint: zh.pasteDraft },
    { kind: "summary", title: zh.summarize, prompt: zh.sumPrompt, hint: zh.pasteSource },
    { kind: "photo", title: zh.readPhoto, prompt: zh.imagePrompt, hint: zh.addPhoto },
    { kind: "inspire", title: zh.inspire, prompt: zh.ideaPrompt, hint: zh.topic },
] as const;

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
    const [rows, save] = useState<Turn[]>([]),
        [list, setList] = useState<z.infer<typeof threads>>([]);
    const [pending, preview] = useState<Turn>(),
        [text, write] = useState(""),
        [busy, setBusy] = useState(Boolean(resume)),
        [error, fail] = useState(""),
        [menu, toggle] = useState(false),
        [version, refresh] = useState(0);
    const [catalog, provide] = useState<ModelDetails[]>([]),
        [preferenceError, reportPreference] = useState(""),
        [choice, pick] = useState(""),
        [modelError, modelFail] = useState(""),
        [catalogVersion, reloadCatalog] = useState(0),
        [search, find] = useState(""),
        [match, locate] = useState<ReadingMatch>(),
        [away, setAway] = useState(false),
        [listStatus, report] = useState(""),
        [intent, chooseIntent] = useState<(typeof suggestions)[number]>();
    const [selection, chooseTool] = useState<Mode | ImageChoice>("auto");
    const [activity, showActivity] = useState("");
    const [draft, attach] = useState<{ file: Attachment; imageId?: string | undefined }[]>([]),
        [processing, progress] = useState(""),
        [drag, over] = useState(false);
    const [recovery, recover] = useState<"changed" | { question: string; draft: typeof draft; mode: Mode }>();
    const files = draft.map((item) => item.file);
    // 从图片进入的工具只在原图仍被选中时生效。用户手动选择的工具独立于附件。
    const tool =
        typeof selection === "string"
            ? selection
            : draft.some((item) => item.imageId === selection.id)
              ? selection.mode
              : "auto";
    const active = useRef<AbortController | null>(null);
    const writes = useRef(Promise.resolve());
    const log = useRef<HTMLDivElement>(null),
        content = useRef<HTMLDivElement>(null),
        field = useRef<HTMLTextAreaElement>(null),
        follow = useRef(true),
        input = useRef<HTMLInputElement>(null),
        panelButton = useRef<HTMLButtonElement>(null),
        closeButton = useRef<HTMLButtonElement>(null);
    const first = rows[0] ?? pending;
    const title = first ? conversationTitle(first.question, first.files?.[0]?.name) : undefined;
    const term = search.trim();
    const query = (term ? "/chats/search" : "/chats") + "?revision=" + version;
    const preferred = choice || catalog.find((item) => item.selected)?.id || rows.at(-1)?.model;
    const model = catalog.find((item) => item.id === preferred) ?? catalog[0];
    const selected = model?.id ?? "";
    const tools = model?.hosted_tools;
    const unavailable =
        (tool === "search" && !tools?.includes("web_search")) ||
        (tool === "image" && !tools?.includes("image_generation"));
    const hasFiles = files.length > 0 || rows.some((t) => t.files?.length);
    const autoTools = tool === "auto" && Boolean(tools?.length);
    const opening =
        autoTools && tools?.includes("web_search") && tools.includes("image_generation") ? zh.prompt : zh.chatHint;
    const ModeIcon = { auto: Compass, search: Globe, image: ImageIcon, chat: MessageCircle }[tool];
    const level = model?.reasoning_efforts.find((v) => v === model.preferred_effort && v !== model.default_effort);
    const balance = useBalance(name, "/usage", version);
    const { confirm, dialog } = useConfirmation();
    const drawer = menu && compact.matches;
    const catalogUrl = "/models?details=1&revision=" + catalogVersion;
    const empty = !rows.length && !pending;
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
    const question = [intent?.prompt, text.trim()].filter(Boolean).join("\n\n") || (files.length ? zh.fileAsk : "");
    const hasImage = files.some((file) => file.images.length);
    const needsPhoto = intent?.kind === "photo" && !hasImage;
    const fileOnly = files.length > 0 && tool !== "image" && tool !== "search";
    const followUp = rows.at(-1)?.image ? zh.imageFollowUp : zh.followUp;
    const chatHint = files.length ? zh.extra : (intent?.hint ?? (empty ? opening : followUp));
    const hint = { auto: chatHint, chat: chatHint, search: zh.webHint, image: hasImage ? zh.editHint : zh.drawHint }[
        tool
    ];
    const tooLong = question.length > messageLimit;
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
        const c = new AbortController();
        void read(name, catalogUrl, catalogResponse, c.signal)
            .then((data) => {
                if (!c.signal.aborted) {
                    provide(data);
                    modelFail(data.length ? "" : zh.modelFail);
                }
            })
            .catch((e) => {
                if (!c.signal.aborted) {
                    modelFail(notice(e));
                }
            });
        return () => c.abort();
    }, [name, catalogUrl]);
    useEffect(() => {
        const restore = () => toggle(false);
        compact.addEventListener("change", restore);
        return () => {
            compact.removeEventListener("change", restore);
            active.current?.abort();
        };
    }, []);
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
    const position = useCallback(() => {
        const box = log.current;
        if (box) {
            const nearEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 48;
            follow.current = nearEnd;
            setAway(!nearEnd);
        }
    }, []);
    const align = useCallback(() => {
        if (follow.current && log.current) {
            log.current.scrollTop = log.current.scrollHeight;
        }
        position();
    }, [position]);
    useLayoutEffect(() => {
        if (rows.length || pending) {
            align();
        }
    }, [rows, pending, align]);
    useLayoutEffect(() => {
        const observer = new ResizeObserver(align);
        if (log.current) {
            observer.observe(log.current);
        }
        // 图片解码会改变内容高度，此时滚动容器的尺寸可能没有变化。
        if (!empty && content.current) {
            observer.observe(content.current);
        }
        return () => observer.disconnect();
    }, [align, empty]);
    function latest() {
        locate(undefined);
        follow.current = true;
        setAway(false);
        align();
    }
    function reset(next: string, data: Turn[], keepDraft = next === id) {
        const seek = data.length > 0 && Boolean(term);
        locate(seek ? { term, index: 0 } : undefined);
        setAway(false);
        follow.current = !seek;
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
    function prefer(change: Preference) {
        if (change.model !== selected) {
            fail("");
        }
        pick(change.model);
        if (change.reasoning_effort !== undefined) {
            provide((items) =>
                items.map((item) =>
                    item.id === change.model
                        ? { ...item, preferred_effort: change.reasoning_effort ?? undefined }
                        : item,
                ),
            );
        }
        // 快速切换时按操作顺序写入，退出前等最后一次保存完成。
        writes.current = writes.current.then(async () => {
            try {
                await request(name, "/preferences", change, AbortSignal.timeout(5000));
                reportPreference("");
            } catch {
                reportPreference(zh.preferenceFailed);
            }
        });
    }
    function beforeExit(leave: () => void) {
        const exit = () => void writes.current.then(leave);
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
    const add = useCallback(
        async (items: File[], reference?: ImageChoice) => {
            if (!items.length || active.current) {
                return;
            }
            if (reference && draft.some((item) => item.imageId === reference.id)) {
                chooseTool(reference);
                fail("");
                field.current?.focus();
                return;
            }
            const all = [...draft];
            if (items.length + all.length > 4) {
                fail(zh.fileTooMany);
                return;
            }
            const names = [...draft.map(({ file }) => file.name), ...items.map((file) => file.name)];
            if (new Set(names).size !== names.length) {
                fail(zh.duplicateFile);
                return;
            }
            const c = new AbortController();
            active.current = c;
            fail("");
            progress(zh.reading);
            try {
                for (const f of items) {
                    all.push({ file: await prepare(f, c.signal, progress), imageId: reference?.id });
                }
                c.signal.throwIfAborted();
                if (!attachments.safeParse(all.map((item) => item.file)).success) {
                    fail(zh.fileTooMany);
                    return;
                }
                attach(all);
                if (reference) {
                    chooseTool(reference);
                    chooseIntent(undefined);
                }
            } catch (e) {
                if (!c.signal.aborted) {
                    fail(mediaMessage(e));
                }
            } finally {
                progress("");
                active.current = null;
                field.current?.focus();
            }
        },
        [draft],
    );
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
                            locate(undefined);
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
                    <form
                        className={drag ? "draft drag" : "draft"}
                        onDragOver={(e) => {
                            e.preventDefault();
                            over(true);
                        }}
                        onDragLeave={() => over(false)}
                        onDrop={(e) => {
                            e.preventDefault();
                            over(false);
                            void add(Array.from(e.dataTransfer.files));
                        }}
                        onSubmit={(e) => {
                            e.preventDefault();
                            void ask();
                        }}
                    >
                        {!pending && files.length > 0 && (
                            <div className="uploads">
                                {files.map((f) => (
                                    <FileChip
                                        key={f.name}
                                        file={f}
                                        remove={() => {
                                            if (!active.current) {
                                                attach(draft.filter((x) => x.file !== f));
                                                fail("");
                                            }
                                        }}
                                    />
                                ))}
                            </div>
                        )}
                        {processing && (
                            <div role="status" className="working">
                                <LoaderCircle className="spin" />
                                {processing}
                                <button
                                    type="button"
                                    className="icon"
                                    aria-label={zh.stopLoading}
                                    onClick={() => active.current?.abort()}
                                >
                                    <X />
                                </button>
                            </div>
                        )}
                        {intent && !pending && (
                            <button
                                className="intent"
                                type="button"
                                disabled={locked}
                                aria-label={zh.clearAction + " · " + intent.title}
                                onClick={() => {
                                    chooseIntent(undefined);
                                    field.current?.focus();
                                }}
                            >
                                <img src={"/" + intent.kind + ".svg"} alt="" width="22" height="22" />
                                <span>{needsPhoto && text.trim() ? zh.addPhoto : intent.prompt}</span>
                                <X />
                            </button>
                        )}
                        <textarea
                            ref={field}
                            rows={2}
                            aria-label={zh.messageLabel}
                            placeholder={drag ? zh.drop : needsPhoto ? zh.addPhoto : hint}
                            value={text}
                            readOnly={busy || Boolean(pending)}
                            aria-invalid={tooLong}
                            onChange={(e) => write(e.target.value)}
                            onPaste={(e) => {
                                if (e.clipboardData.files.length) {
                                    e.preventDefault();
                                    void add(Array.from(e.clipboardData.files));
                                }
                            }}
                            onKeyDown={(e) => {
                                if (
                                    e.key === "Enter" &&
                                    !e.shiftKey &&
                                    !e.nativeEvent.isComposing &&
                                    e.keyCode !== 229
                                ) {
                                    e.preventDefault();
                                    void ask();
                                }
                            }}
                        />
                        <div className="toolbar">
                            <input
                                hidden
                                ref={input}
                                type="file"
                                accept={accepted}
                                multiple
                                onChange={(e) => {
                                    const items = Array.from(e.currentTarget.files ?? []);
                                    e.currentTarget.value = "";
                                    void add(items);
                                }}
                            />
                            <button
                                className="attach"
                                type="button"
                                disabled={locked}
                                aria-label={zh.upload}
                                title={zh.formats}
                                onClick={() => input.current?.click()}
                            >
                                <Paperclip />
                                <span>{zh.upload}</span>
                            </button>
                            {tools?.length || unavailable ? (
                                <label
                                    className="toolMode"
                                    data-mode={tool}
                                    title={autoTools ? (hasFiles ? zh.privateHint : zh.toolHint) : zh.modes[tool]}
                                >
                                    <ModeIcon size={17} />
                                    <span className="modeName">{zh.modes[tool]}</span>
                                    <span className="modeShort">{zh.shortModes[tool]}</span>
                                    <ChevronDown size={14} />
                                    <select
                                        aria-label={zh.tools}
                                        value={tool}
                                        disabled={locked}
                                        onChange={(e) => {
                                            chooseTool(mode.parse(e.target.value));
                                            fail("");
                                            field.current?.focus();
                                        }}
                                    >
                                        <option value="auto">{zh.modes.auto}</option>
                                        {unavailable && (
                                            <option value={tool} disabled>
                                                {zh.modes[tool]}
                                            </option>
                                        )}
                                        {tools?.includes("web_search") && (
                                            <option value="search">{zh.modes.search}</option>
                                        )}
                                        {tools?.includes("image_generation") && (
                                            <option value="image">{zh.modes.image}</option>
                                        )}
                                        <option value="chat">{zh.modes.chat}</option>
                                    </select>
                                </label>
                            ) : null}
                            {modelError ? (
                                <button
                                    type="button"
                                    className="retry"
                                    onClick={() => {
                                        modelFail("");
                                        reloadCatalog((v) => v + 1);
                                    }}
                                >
                                    {zh.reloadModels}
                                </button>
                            ) : (
                                <label className="picker" title={catalog.length === 1 ? zh.oneModel : zh.pick}>
                                    {selected && (
                                        <span className="compactModel" aria-hidden="true">
                                            {modelLabel(selected).replace(/^GPT-/, "")}
                                        </span>
                                    )}
                                    <select
                                        value={selected}
                                        aria-label={zh.pick}
                                        disabled={locked || !catalog.length}
                                        onChange={(e) => prefer({ model: e.target.value })}
                                    >
                                        {!catalog.length && <option value="">{zh.loadingModels}</option>}
                                        {catalog.map(({ id: m }) => (
                                            <option key={m} value={m} title={m}>
                                                {modelLabel(m)}
                                            </option>
                                        ))}
                                    </select>
                                    <ChevronDown />
                                </label>
                            )}
                            {!modelError && model && model.reasoning_efforts.length > 0 && (
                                <EffortPicker
                                    model={model}
                                    level={level}
                                    locked={locked}
                                    onChange={(value) =>
                                        prefer({
                                            model: selected,
                                            reasoning_effort: value && value !== model.default_effort ? value : null,
                                        })
                                    }
                                />
                            )}
                            {pending ? (
                                <button
                                    type="button"
                                    className="send"
                                    aria-label={zh.stop}
                                    title={zh.stop}
                                    onClick={() => active.current?.abort("stop")}
                                >
                                    <Square fill="currentColor" />
                                </button>
                            ) : (
                                <button
                                    type="submit"
                                    className="send"
                                    aria-label={zh.send}
                                    title={zh.send}
                                    disabled={!ready}
                                >
                                    <ArrowUp />
                                </button>
                            )}
                        </div>
                    </form>
                    {!pending && tool === "search" && <small className="fileHint">{zh.searchWarning}</small>}
                    {!pending && hasFiles && autoTools && <small className="fileHint">{zh.privateHint}</small>}
                    {files.length > 0 && !pending && (
                        <small className="fileHint">
                            {files.length} {zh.draftFiles} · {zh.fileHint}
                        </small>
                    )}
                    {empty && (
                        <div className="ideas">
                            {suggestions.map((option) => (
                                <button
                                    type="button"
                                    disabled={locked}
                                    key={option.kind}
                                    title={option.prompt}
                                    aria-pressed={intent === option}
                                    onClick={() => {
                                        const next = intent === option ? undefined : option;
                                        chooseIntent(next);
                                        if (next?.kind === "photo" && !hasImage) {
                                            input.current?.click();
                                        } else {
                                            field.current?.focus();
                                        }
                                    }}
                                >
                                    <img src={"/" + option.kind + ".svg"} alt="" width="28" height="28" />
                                    {option.title}
                                </button>
                            ))}
                        </div>
                    )}
                </section>
                <small className="disclaimer">{zh.disclaimer}</small>
            </main>
            {dialog}
        </div>
    );
}
