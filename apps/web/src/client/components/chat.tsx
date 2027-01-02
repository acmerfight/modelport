import { ArrowDown, Check, Copy, Ellipsis, PanelLeft, Pencil, Plus, SquarePen, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { Turn } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import type { ChatActions, ChatView } from "../view-models/chat.ts";
import type { Profile } from "../view-models/session.ts";
import type { ListState } from "../view-models/threads.ts";
import { copyConversation } from "./answer.ts";
import { Balance, Brand, Logout, useConfirmation, Warning } from "./common.tsx";
import { Composer } from "./composer.tsx";
import { CopyAction } from "./copy.ts";
import { ActionMenu } from "./menu.tsx";
import { Messages } from "./messages.tsx";
import { newChatKeys, warnBeforeLeaving } from "./navigation.ts";
import { ThreadList } from "./thread-list.tsx";
import { DiagramScope } from "./utils/diagram-renderer.tsx";
import { Matches } from "./utils/matches.tsx";
import { QuoteSelection } from "./utils/quote.tsx";
import { useTranscript } from "./utils/use-transcript.ts";

const compact = matchMedia("(width < 1024px)");
// 触屏自动聚焦会弹出键盘，遮住大半页面。
const precise = matchMedia("(pointer: fine)");
function RenameDialog({
    title,
    limit,
    close,
    rename,
}: {
    readonly title: string;
    readonly limit: number;
    readonly close: () => void;
    readonly rename: (title: string) => Promise<void>;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        dialog.current?.showModal();
        dialog.current?.querySelector("input")?.select();
    }, []);
    return (
        <dialog ref={dialog} className="decision secrets" aria-label={zh.renameTitle} onClose={close}>
            <h2>{zh.renameTitle}</h2>
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    void rename(String(new FormData(e.currentTarget).get("title") ?? ""));
                    dialog.current?.close();
                }}
            >
                <label>
                    {zh.renameHint}
                    <input name="title" defaultValue={title} maxLength={limit} autoComplete="off" />
                </label>
                <div className="actions">
                    <button type="button" onClick={() => dialog.current?.close()}>
                        {zh.cancel}
                    </button>
                    <button type="submit" value="apply">
                        {zh.save}
                    </button>
                </div>
            </form>
        </dialog>
    );
}
type Props = {
    readonly data: ChatView;
    readonly threads: ListState;
    readonly profile: Profile;
    readonly label: string;
    readonly planRequest: string;
    readonly actions: ChatActions;
};
export function Chat({ data, threads, profile, label, planRequest, actions }: Props) {
    const { id, rows, pending, activity, busy, empty, dirty, locked, title, ready, recovery, balance, tools } = data;
    const { unsaved } = data;

    const { search } = threads;
    const { find } = actions;
    const [menu, toggle] = useState(false);
    const [narrow, setNarrow] = useState(compact.matches);
    const [renaming, setRenaming] = useState(false);
    const [copied, setCopied] = useState<"ready" | "copied" | "failed">("ready");
    const searchField = useRef<HTMLInputElement>(null);
    const field = useRef<HTMLTextAreaElement>(null);
    const { confirm, dialog } = useConfirmation();
    const drawer = menu && narrow;
    const { away, match, fresh, locate, log, content, position, latest, begin, seekTo } = useTranscript(
        id,
        rows,
        pending,
        actions,
    );
    const panelButton = useRef<HTMLButtonElement>(null),
        closeButton = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (unsaved) {
            window.addEventListener("beforeunload", warnBeforeLeaving);
        }
        return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
    }, [unsaved]);
    const { finished } = data;
    const [missed, miss] = useState(false);
    // 页面在后台时完成的回答，在标签页标题上留个记号，看到页面就清除。
    useEffect(() => {
        if (finished && document.hidden) {
            miss(true);
        }
    }, [finished]);
    useEffect(() => {
        const notice = () => {
            if (!document.hidden) {
                miss(false);
            }
        };
        document.addEventListener("visibilitychange", notice);
        return () => document.removeEventListener("visibilitychange", notice);
    }, []);
    useEffect(() => {
        document.title = (missed ? "● " : "") + (title ? title + " · ModelPort" : zh.brand);
        return () => {
            document.title = zh.brand;
        };
    }, [title, missed]);
    useEffect(() => {
        const restore = () => {
            toggle(false);
            setNarrow(compact.matches);
        };
        compact.addEventListener("change", restore);
        return () => {
            compact.removeEventListener("change", restore);
        };
    }, []);
    useEffect(() => {
        if (precise.matches && !compact.matches) {
            field.current?.focus();
        }
    }, []);
    // 操作让按钮消失后，焦点落到输入框。触屏改用列表按钮，避免弹出键盘。
    const settleFocus = useCallback(() => {
        (precise.matches ? field : panelButton).current?.focus({ preventScroll: true });
    }, []);
    // 焦点在撤销按钮上时提示到期，焦点回到输入框，不会丢失。
    const undoing = useRef(false);
    useEffect(() => {
        if (!data.removal && undoing.current) {
            undoing.current = false;
            settleFocus();
        }
    }, [data.removal, settleFocus]);
    const { newChat, collapse } = actions;
    const [drag, over] = useState(false);
    const { add: attach } = actions;
    // 整页都能放下文件。落在输入框外时，浏览器默认会离开页面并打开文件。
    useEffect(() => {
        const holdsFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
        function hover(event: DragEvent) {
            if (holdsFiles(event)) {
                event.preventDefault();
                over(!document.querySelector("dialog[open]"));
            }
        }
        function leave(event: DragEvent) {
            if (!event.relatedTarget) {
                over(false);
            }
        }
        function drop(event: DragEvent) {
            if (holdsFiles(event)) {
                event.preventDefault();
                over(false);
                if (!document.querySelector("dialog[open]")) {
                    void attach(Array.from(event.dataTransfer?.files ?? []));
                }
            }
        }
        document.addEventListener("dragover", hover);
        document.addEventListener("dragleave", leave);
        document.addEventListener("drop", drop);
        return () => {
            document.removeEventListener("dragover", hover);
            document.removeEventListener("dragleave", leave);
            document.removeEventListener("drop", drop);
        };
    }, [attach]);
    useEffect(() => {
        function shortcut(event: KeyboardEvent) {
            const key = event.key.toLowerCase();
            if (!(event.ctrlKey || event.metaKey) || event.altKey || document.querySelector("dialog[open]")) {
                return;
            }
            if (key === "k" && !event.shiftKey) {
                event.preventDefault();
                if (compact.matches) {
                    toggle(true);
                } else {
                    collapse(false);
                }
                // 侧栏展开后输入框才能获得焦点。
                requestAnimationFrame(() => searchField.current?.focus());
            } else if (key === "o" && event.shiftKey) {
                event.preventDefault();
                newChat();
                toggle(false);
                field.current?.focus();
            }
        }
        document.addEventListener("keydown", shortcut);
        return () => document.removeEventListener("keydown", shortcut);
    }, [newChat, collapse]);
    useEffect(() => {
        if (!drawer || dialog) {
            return;
        }
        closeButton.current?.focus();
        function closeOnEscape(event: KeyboardEvent) {
            if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
                toggle(false);
            }
        }
        document.addEventListener("keydown", closeOnEscape);
        return () => {
            document.removeEventListener("keydown", closeOnEscape);
            panelButton.current?.focus();
        };
    }, [drawer, dialog]);

    function focused(turns: readonly Turn[]) {
        const seek = seekTo(turns, search.trim());
        toggle(false);
        if (!seek && !compact.matches) {
            field.current?.focus();
        }
        return seek;
    }
    async function open(target: string) {
        const turns = await actions.open(target);
        if (turns) {
            focused(turns);
        }
    }
    function remove() {
        actions.remove();
        focused([]);
        settleFocus();
    }
    async function undo() {
        const turns = await actions.undo();
        if (turns && !focused(turns)) {
            settleFocus();
        }
    }
    function togglePanel() {
        if (narrow) {
            toggle((x) => !x);
        } else {
            collapse(!data.collapsed);
        }
    }
    async function ask() {
        if (ready) {
            begin(data.editing ? rows.length - 1 : rows.length);
            await actions.ask();
        } else {
            actions.queue();
        }
    }
    async function regenerate() {
        begin(rows.length - 1);
        if (precise.matches) {
            field.current?.focus();
        }
        await actions.regenerate();
    }
    async function copyAll() {
        try {
            await navigator.clipboard.writeText(copyConversation(title ?? zh.newChat, rows));
            setCopied("copied");
        } catch {
            setCopied("failed");
        }
    }
    function quote(text: string) {
        actions.quote(text);
        // 等输入框更新后把光标放到引用后面，直接写问题。
        requestAnimationFrame(() => {
            const box = field.current;
            box?.focus();
            box?.setSelectionRange(box.value.length, box.value.length);
            box?.scrollTo(0, box.scrollHeight);
        });
    }
    function revise() {
        actions.revise();
        field.current?.focus();
    }
    const add = useCallback<ChatActions["add"]>(
        async (items, reference) => {
            await actions.add(items, reference);
            field.current?.focus();
        },
        [actions.add],
    );
    function beforeExit(leave: () => void) {
        const exit = () => actions.afterSave(leave);
        if (!data.leave) {
            exit();
            return;
        }
        if (drawer) {
            toggle(false);
        }
        confirm({ ...data.leave, apply: exit });
    }
    function navigate(target?: string) {
        if (target) {
            void open(target);
        } else {
            actions.newChat();
            focused([]);
        }
    }
    const split = (narrow ? menu : data.collapsed) ? "chat expanded" : "chat";
    const turns = pending ? [...rows, pending] : rows;
    return (
        <div className={[split, empty && "empty", busy && "opening"].filter(Boolean).join(" ")}>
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
                        onClick={togglePanel}
                    >
                        <PanelLeft />
                    </button>
                </div>
                <button
                    type="button"
                    className="new"
                    aria-keyshortcuts="Control+Shift+O Meta+Shift+O"
                    title={zh.newChat + " · " + newChatKeys}
                    onClick={() => navigate()}
                >
                    <SquarePen />
                    {zh.newChat}
                </button>
                <ThreadList
                    groups={threads.groups}
                    field={searchField}
                    listStatus={threads.listStatus}
                    unread={threads.unread}
                    search={search}
                    find={(value) => {
                        find(value);
                        locate(undefined);
                    }}
                    id={data.opening ?? id}
                    navigate={navigate}
                />
                <Balance balance={balance} member />
                <Logout profile={profile} label={label} beforeExit={beforeExit} dirty={dirty} />
            </aside>
            <main inert={drawer}>
                <header className="row">
                    <button
                        className="icon sideToggle"
                        ref={panelButton}
                        aria-controls="conversations"
                        aria-expanded={narrow ? drawer : !data.collapsed}
                        type="button"
                        aria-label={zh.menu}
                        title={zh.menu}
                        onClick={togglePanel}
                    >
                        <PanelLeft />
                    </button>
                    {match ? (
                        <Matches log={log} selection={match} select={locate} />
                    ) : (
                        <>
                            {empty ? <Brand /> : <h1>{title ?? zh.newChat}</h1>}
                            {rows.length > 0 && (
                                <ActionMenu
                                    label={zh.chatActions}
                                    className="icon"
                                    disabled={locked}
                                    onOpen={() => setCopied("ready")}
                                    items={[
                                        {
                                            label: zh.rename,
                                            icon: <Pencil />,
                                            run: () => setRenaming(true),
                                        },
                                        {
                                            stay: "copy",
                                            label: { ready: zh.copyChat, copied: zh.copied, failed: zh.copyChatFailed }[
                                                copied
                                            ],
                                            icon: copied === "copied" ? <Check /> : <Copy />,
                                            run: () => void copyAll(),
                                        },
                                        { label: zh.remove, icon: <Trash2 />, danger: true, run: remove },
                                    ]}
                                >
                                    <Ellipsis />
                                </ActionMenu>
                            )}
                            <button
                                type="button"
                                className="icon mobile"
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
                        <div className={match ? "content found" : "content"} ref={content}>
                            <DiagramScope key={id}>
                                {turns.map((turn, index) => (
                                    <Messages
                                        image={actions.image}
                                        key={id + "-" + turn.seq}
                                        turn={turn}
                                        uploads={turn === pending ? data.sending : data.uploads.get(turn.seq)?.items}
                                        streaming={turn === pending}
                                        activity={turn === pending ? activity : undefined}
                                        since={turn === pending ? data.since : undefined}
                                        showModel={turn !== pending && data.showReplyModels}
                                        onUse={turn.image && !locked ? add : undefined}
                                        canEdit={Boolean(turn.image && tools.image)}
                                        fresh={turn.seq === fresh}
                                        onRevise={index === rows.length - 1 && data.revisable ? revise : undefined}
                                        onRegenerate={
                                            index === rows.length - 1 && data.regenerable ? regenerate : undefined
                                        }
                                    />
                                ))}
                            </DiagramScope>
                        </div>
                    )}
                </div>
                {!busy && <QuoteSelection log={log} quote={quote} />}
                {data.removal && (
                    <div className="undo" role="status">
                        <span>{data.removal}</span>
                        <button
                            type="button"
                            onClick={() => void undo()}
                            onPointerEnter={() => actions.holdRemoval(true)}
                            onPointerLeave={() => actions.holdRemoval(false)}
                            onFocus={() => {
                                undoing.current = true;
                                actions.holdRemoval(true);
                            }}
                            onBlur={() => {
                                undoing.current = false;
                                actions.holdRemoval(false);
                            }}
                        >
                            {zh.undo}
                        </button>
                    </div>
                )}
                <p className="spoken" role="status">
                    {data.announcement}
                </p>
                <p className="spoken" role="status">
                    {{ ready: "", copied: zh.copied, failed: zh.copyChatFailed }[copied]}
                </p>
                <section className="compose" aria-label={zh.newChat}>
                    {!empty && away && (
                        <button
                            className="latest"
                            type="button"
                            aria-label={zh.latest}
                            title={zh.latest}
                            onClick={(event) => {
                                latest();
                                if (document.activeElement === event.currentTarget) {
                                    settleFocus();
                                }
                            }}
                        >
                            <ArrowDown />
                        </button>
                    )}
                    {empty && (
                        <div className="greeting">
                            <h1 className={busy ? "late" : undefined}>{busy ? zh.wait : zh.helloTitle}</h1>
                        </div>
                    )}
                    {balance.inactive && (
                        <div className="error limit" role="status">
                            <span>{balance.error ? zh.refreshFailed : balance.inactive + "，" + zh.help}</span>
                            {!balance.error && <CopyAction label={zh.askAdmin} read={() => planRequest} />}
                            <button type="button" disabled={balance.busy} onClick={balance.reload}>
                                {balance.busy ? zh.updating : zh.refresh}
                            </button>
                        </div>
                    )}
                    {recovery && (
                        <div className="error limit" role="alert">
                            <span>{recovery}</span>
                            <button type="button" disabled={locked} onClick={() => void open(id)}>
                                {busy ? zh.updating : zh.syncChat}
                            </button>
                        </div>
                    )}
                    {data.regenerating && (
                        <div role="status" className="stopNotice">
                            {zh.regenerating}
                        </div>
                    )}
                    {data.stopped && (
                        <div role="status" className="stopNotice">
                            {zh.stopped}
                        </div>
                    )}
                    <Warning message={data.warning} />
                    <Composer
                        state={data}
                        actions={actions}
                        field={field}
                        add={add}
                        ask={ask}
                        pending={Boolean(pending)}
                        empty={empty}
                        busy={busy}
                        locked={locked}
                        ready={ready}
                        drag={drag && !locked}
                    />
                </section>
                <small className="disclaimer">{zh.disclaimer}</small>
            </main>
            {dialog}
            {renaming && (
                <RenameDialog
                    limit={data.titleLimit}
                    title={title ?? ""}
                    rename={actions.rename}
                    close={() => setRenaming(false)}
                />
            )}
        </div>
    );
}
