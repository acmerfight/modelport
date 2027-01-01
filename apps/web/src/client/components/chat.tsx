import { ArrowDown, PanelLeft, Plus, SquarePen, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { Turn } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import type { ChatActions, ChatView } from "../view-models/chat.ts";
import type { Profile } from "../view-models/session.ts";
import type { ListState } from "../view-models/threads.ts";
import { Balance, Brand, Logout, useConfirmation, Warning } from "./common.tsx";
import { Composer } from "./composer.tsx";
import { Messages } from "./messages.tsx";
import { warnBeforeLeaving } from "./navigation.ts";
import { ThreadList } from "./thread-list.tsx";
import { DiagramScope } from "./utils/diagram-renderer.tsx";
import { Matches } from "./utils/matches.tsx";
import { useTranscript } from "./utils/use-transcript.ts";

const compact = matchMedia("(width < 1024px)");
type Props = {
    readonly data: ChatView;
    readonly threads: ListState;
    readonly profile: Profile;
    readonly label: string;
    readonly actions: ChatActions;
};
export function Chat({ data, threads, profile, label, actions }: Props) {
    const { id, rows, pending, activity, busy, empty, dirty, locked, title, ready, recovery, balance, tools } = data;
    const { unsaved } = data;

    const { search } = threads;
    const { find } = actions;
    const [menu, toggle] = useState(false);
    const field = useRef<HTMLTextAreaElement>(null);
    const { confirm, dialog } = useConfirmation();
    const drawer = menu && compact.matches;
    const { away, match, fresh, locate, log, content, position, latest, begin, seekTo } = useTranscript(rows, pending);
    const panelButton = useRef<HTMLButtonElement>(null),
        closeButton = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (unsaved) {
            window.addEventListener("beforeunload", warnBeforeLeaving);
        }
        return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
    }, [unsaved]);
    useEffect(() => {
        document.title = title ? title + " · ModelPort" : zh.brand;
        return () => {
            document.title = zh.brand;
        };
    }, [title]);
    useEffect(() => {
        const restore = () => toggle(false);
        compact.addEventListener("change", restore);
        return () => {
            compact.removeEventListener("change", restore);
        };
    }, []);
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
    }
    async function open(target: string) {
        const turns = await actions.open(target);
        if (turns) {
            focused(turns);
        }
    }
    async function remove() {
        if (await actions.remove()) {
            focused([]);
        }
    }
    async function ask() {
        if (ready) {
            begin(data.editing ? rows.length - 1 : rows.length);
            await actions.ask();
        }
    }
    async function regenerate() {
        begin(rows.length - 1);
        await actions.regenerate();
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
                <button type="button" className="new" onClick={() => navigate()}>
                    <SquarePen />
                    {zh.newChat}
                </button>
                <ThreadList
                    list={threads.list}
                    listStatus={threads.listStatus}
                    search={search}
                    find={(value) => {
                        find(value);
                        locate(undefined);
                    }}
                    id={id}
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
                            {empty ? <Brand /> : <h1>{title ?? zh.newChat}</h1>}
                            {rows.length > 0 && (
                                <button
                                    type="button"
                                    className="icon danger"
                                    aria-label={zh.remove}
                                    title={zh.remove}
                                    disabled={locked}
                                    onClick={() => {
                                        confirm({
                                            ...data.deletion,
                                            apply: () => void remove(),
                                        });
                                    }}
                                >
                                    <Trash2 />
                                </button>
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
                        <div className="content" role="log" ref={content}>
                            <DiagramScope key={id}>
                                {rows.map((turn, index) => (
                                    <Messages
                                        image={actions.image}
                                        key={id + "-" + turn.seq}
                                        turn={turn}
                                        showModel={data.showReplyModels}
                                        onUse={turn.image && !locked ? add : undefined}
                                        canEdit={Boolean(turn.image && tools.image)}
                                        fresh={turn.seq === fresh}
                                        onRevise={index === rows.length - 1 && data.revisable ? revise : undefined}
                                        onRegenerate={
                                            index === rows.length - 1 && data.regenerable ? regenerate : undefined
                                        }
                                    />
                                ))}
                                {pending && (
                                    <Messages
                                        image={actions.image}
                                        activity={activity}
                                        turn={pending}
                                        fresh={pending.seq === fresh}
                                        streaming
                                    />
                                )}
                            </DiagramScope>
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
                            <span>{recovery}</span>
                            <button type="button" disabled={locked} onClick={() => void open(id)}>
                                {busy ? zh.updating : zh.syncChat}
                            </button>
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
                    />
                </section>
                <small className="disclaimer">{zh.disclaimer}</small>
            </main>
            {dialog}
        </div>
    );
}
