import { z } from "zod";
import { createStore } from "zustand/vanilla";
import {
    type Attachment,
    attachmentLimit,
    attachments,
    history,
    type Mode,
    mode,
    offeredEffort,
    type Turn,
    turnLimit,
} from "../../shared/contracts/api.ts";
import { conversationTitle, zh } from "../../shared/locale/zh.ts";
import { hasCode, notice, read, receive, request } from "../services/api.ts";
import { prepare } from "../services/media.ts";
import { MediaError } from "../services/media-error.ts";
import { balanceView, createBalance } from "./balance.ts";
import { type Draft, describeDraft, emptyDraft, type ImageChoice, suggestions } from "./draft.ts";
import { createModels, type ModelState, modelView, selectedModel } from "./models.ts";
import { snapshot } from "./state.ts";
import { createThreads } from "./threads.ts";

type Work =
    | { readonly kind: "idle" }
    | { readonly kind: "opening"; readonly controller: AbortController }
    | { readonly kind: "reading"; readonly controller: AbortController; readonly message: string }
    | {
          readonly kind: "sending";
          readonly controller: AbortController;
          readonly pending: Turn;
          readonly activity: string;
      };
type Recovery =
    | "changed"
    | "delete"
    | { readonly question: string; readonly draft: Draft["draft"]; readonly mode: Mode };
type ChatState = Draft & {
    readonly id: string;
    readonly rows: readonly Turn[];
    readonly work: Work;
    readonly recovery: Recovery | undefined;
    readonly stopped: boolean;
    readonly error: string;
};

function describe(chat: ChatState, models: ModelState, inactive: string) {
    const { rows, work, recovery } = chat;
    const pending = work.kind === "sending" ? work.pending : undefined;
    const first = rows[0] ?? pending;
    const title = first ? conversationTitle(first.question, first.files?.[0]?.name) : undefined;
    const selection = selectedModel(models, rows.at(-1)?.model ?? undefined);
    const draft = describeDraft(chat, rows, selection.model, !first);
    const locked = work.kind !== "idle";
    const modified = Boolean(chat.text.trim() || draft.files.length);
    return {
        ...selection,
        ...draft,
        pending,
        title,
        modified,
        locked,
        empty: !first,
        busy: work.kind === "opening",
        processing: work.kind === "reading" ? work.message : "",
        activity: work.kind === "sending" ? work.activity : "",
        dirty: modified || work.kind === "sending" || work.kind === "reading",
        ready: Boolean(
            selection.selected && !inactive && !recovery && !locked && rows.length < turnLimit && draft.sendable,
        ),
    };
}
export function createChat(name: string) {
    const state = createStore<ChatState>(() => ({
        ...emptyDraft(),
        id: "",
        rows: [],
        work: { kind: "idle" },
        recovery: undefined,
        stopped: false,
        error: "",
    }));
    const models = createModels(name);
    const balance = createBalance(name, "/usage");
    const threads = createThreads(name);
    const lifetime = new AbortController();
    const { getState: get, setState: set } = state;
    function refresh() {
        balance.reload();
        threads.reload();
    }
    function start() {
        set({ id: crypto.randomUUID() });
        const route = z.object({ account: z.literal(name), chat: z.uuid() }).safeParse(window.history.state);
        models.reload();
        refresh();
        if (route.success) {
            void open(route.data.chat);
        } else {
            window.history.replaceState(null, "");
        }
    }
    function stop(reason: "session" | "unload") {
        lifetime.abort();
        const { work } = get();
        if (work.kind !== "idle") {
            work.controller.abort();
        }
        threads.stop();
        models.stop(reason);
        balance.stop();
    }
    function reset(id: string, rows: readonly Turn[], keepDraft = false) {
        set({ ...(keepDraft ? {} : emptyDraft()), id, rows, recovery: undefined, error: "", stopped: false });
        window.history.replaceState(rows.length ? { account: name, chat: id } : null, "");
    }
    function newChat() {
        if (get().work.kind !== "idle") {
            return;
        }
        reset(crypto.randomUUID(), []);
        threads.find("");
    }
    async function open(target: string, remove = false) {
        const current = get();
        if (current.work.kind !== "idle") {
            return;
        }
        const { id, rows, draft, recovery } = current;
        const syncing = !remove && recovery && target === id;
        const c = new AbortController();
        set({ work: { kind: "opening", controller: c } });
        try {
            if (remove) {
                await request(name, "/chats/" + target + "?revision=" + rows.length, undefined, c.signal, {
                    remove: true,
                });
                c.signal.throwIfAborted();
                reset(crypto.randomUUID(), [], Boolean(current.text.trim() || draft.length));
                refresh();
                return [];
            }
            const turns = await read(name, "/chats/" + target, history, c.signal);
            c.signal.throwIfAborted();
            // 只有首轮编号由本页独占。后续轮次可能来自其他设备，不能据此清空草稿。
            const { question, tool } = describe(current, models.state.getState(), "");
            const restored =
                !rows.length &&
                recovery &&
                typeof recovery !== "string" &&
                recovery.draft === draft &&
                recovery.mode === tool &&
                recovery.question === question &&
                turns[0]?.question === question;
            reset(target, turns, target === id && !restored);
            if (syncing && turns.length === rows.length) {
                set({ error: zh.noNewReply });
            }
            return turns;
        } catch (e) {
            if (c.signal.aborted) {
                return;
            }
            if (remove && hasCode(e, "changed")) {
                set({ error: "", recovery: "delete" });
                return;
            }
            if (syncing && hasCode(e, "missing")) {
                reset(rows.length ? crypto.randomUUID() : id, [], true);
                set({ error: rows.length ? zh.deletedDraft : zh.noNewReply });
                return [];
            }
            if (!rows.length) {
                window.history.replaceState(null, "");
            }
            set({ error: notice(e) });
            return;
        } finally {
            if (!c.signal.aborted) {
                if (syncing) {
                    refresh();
                }
                set({ work: { kind: "idle" } });
            }
        }
    }
    async function add(items: readonly File[], reference?: ImageChoice) {
        const { draft, work } = get();
        if (!items.length || work.kind !== "idle") {
            return;
        }
        if (reference && draft.some((item) => item.imageId === reference.id)) {
            set({ selection: reference, error: "" });
            return;
        }
        if (items.length + draft.length > attachmentLimit) {
            set({ error: zh.fileTooMany });
            return;
        }
        const names = [...draft.map((item) => item.file.name), ...items.map((file) => file.name)];
        if (new Set(names).size !== names.length) {
            set({ error: zh.duplicateFile });
            return;
        }
        const c = new AbortController();
        const progress = (message: string) => {
            if (!c.signal.aborted) {
                set({ work: { kind: "reading", controller: c, message } });
            }
        };
        set({ error: "" });
        progress(zh.reading);
        try {
            const all = [...draft];
            for (const item of items) {
                all.push({ file: await prepare(item, c.signal, progress), imageId: reference?.id });
                c.signal.throwIfAborted();
            }
            if (!attachments.safeParse(all.map((item) => item.file)).success) {
                set({ error: zh.fileTooMany });
                return;
            }
            set({ draft: all, ...(reference ? { selection: reference, intent: undefined } : {}) });
        } catch (error) {
            if (!c.signal.aborted) {
                set({ error: error instanceof MediaError ? zh[error.code] : zh.cannotRead });
            }
        } finally {
            if (!lifetime.signal.aborted) {
                set({ work: { kind: "idle" } });
            }
        }
    }
    function cancel() {
        const { work } = get();
        if (work.kind === "reading" || work.kind === "sending") {
            work.controller.abort("stop");
        }
    }
    async function ask() {
        const current = get();
        const usage = balanceView(balance.state.getState(), balance.reload);
        const { ready, question, tool, selected, files, level } = describe(
            current,
            models.state.getState(),
            usage.inactive,
        );
        if (!ready) {
            return;
        }
        const { id, rows, text, draft } = current;
        const c = new AbortController();
        const attempt = { id, revision: rows.length, request_id: crypto.randomUUID() };
        const base = {
            seq: rows.length,
            question,
            model: selected,
            files: files.map(({ name, kind }) => ({ name, kind })),
        };
        let answer = "";
        function preview(activity: string) {
            if (!c.signal.aborted) {
                set({ work: { kind: "sending", controller: c, pending: { ...base, answer }, activity } });
            }
        }
        set({ error: "", text: "", stopped: false });
        preview("");
        try {
            const result = await receive(
                name,
                attempt.request_id,
                {
                    id,
                    revision: rows.length,
                    mode: tool,
                    text: question,
                    model: selected,
                    reasoning_effort: level,
                    files,
                },
                c.signal,
                (delta) => {
                    answer += delta;
                    preview("");
                },
                (value) => preview(value === "searching" ? zh.webSearching : zh.drawing),
            );
            c.signal.throwIfAborted();
            reset(id, [...rows, { ...base, ...result }]);
        } catch (e) {
            if (lifetime.signal.aborted) {
                return;
            }
            set({ text });
            const recovery = { question, draft, mode: tool };
            if (c.signal.reason === "stop") {
                try {
                    await request(
                        name,
                        "/chats/cancel",
                        attempt,
                        AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]),
                    );
                    if (!lifetime.signal.aborted) {
                        set({ stopped: true });
                    }
                } catch {
                    if (!lifetime.signal.aborted) {
                        set({ recovery });
                    }
                }
            } else if (hasCode(e, "changed")) {
                set({ recovery: "changed" });
            } else if (
                hasCode(e, "timeout") ||
                hasCode(e, "cancelled") ||
                hasCode(e, "duplicate") ||
                hasCode(e, "interrupted") ||
                hasCode(e, "unavailable")
            ) {
                set({ recovery });
            } else {
                set({ error: notice(e, tool) });
            }
        } finally {
            if (!lifetime.signal.aborted) {
                set({ work: { kind: "idle" } });
                refresh();
            }
        }
    }
    async function image(id: string, signal: AbortSignal) {
        const response = await request(name, "/images/" + id, undefined, AbortSignal.any([signal, lifetime.signal]));
        if (response.headers.get("content-type") !== "image/jpeg") {
            throw new MediaError("cannotRead");
        }
        return response.blob();
    }
    function prefer(change: Parameters<typeof models.prefer>[0]) {
        const previous = get().rows.at(-1)?.model ?? undefined;
        if (change.model !== selectedModel(models.state.getState(), previous).selected) {
            set({ error: "" });
        }
        models.prefer(change);
    }
    return {
        prefer,
        state: snapshot(state),
        models,
        threads,
        balance,
        start,
        stop,
        newChat,
        open,
        cancel,
        ask,
        add,
        image,
        write: (text: string) => set({ text, stopped: false }),
        chooseIntent: (intent: Draft["intent"]) => set({ intent }),
        chooseTool(value: string) {
            const selection = mode.safeParse(value);
            if (selection.success && get().work.kind === "idle") {
                set({ selection: selection.data, error: "" });
            }
        },
        removeFile(file: Attachment) {
            if (get().work.kind === "idle") {
                set(({ draft }) => ({ draft: draft.filter((x) => x.file !== file), error: "" }));
            }
        },
    };
}
export type Chat = ReturnType<typeof createChat>;
export function chatView(chat: Chat, data: ChatState, catalogue: ModelState, balance: ReturnType<typeof balanceView>) {
    const view = describe(data, catalogue, balance.inactive);
    const { catalog, modelError, preferenceError } = modelView(catalogue);
    const models = {
        catalog,
        modelError,
        model: view.model,
        selected: view.selected,
        level: view.level,
        reload: chat.models.reload,
        chooseModel(id: string) {
            if (catalog.some((entry) => entry.id === id)) {
                chat.prefer({ model: id });
            }
        },
        chooseEffort(value: string) {
            const level = offeredEffort(view.model?.reasoning_efforts ?? [], value);
            if (view.model && (level || !value)) {
                chat.prefer({
                    model: view.selected,
                    reasoning_effort: level && level !== view.model.default_effort ? level : null,
                });
            }
        },
    };
    return {
        ...view,
        models,
        suggestions,
        id: data.id,
        rows: data.rows,
        showReplyModels: data.rows.some((turn) => turn.model !== view.selected),
        recovery: data.recovery
            ? data.recovery === "changed"
                ? zh.changedDraft
                : data.recovery === "delete"
                  ? zh.deleteConflict
                  : zh.uncertainReply
            : "",
        stopped: data.stopped && !data.error && !data.recovery,
        warning: view.tooLong
            ? zh.fullDraft
            : data.error ||
              (!balance.inactive && modelError) ||
              (view.unavailable && zh.unavailableMode) ||
              preferenceError ||
              (data.rows.length >= turnLimit ? zh.tooLong : ""),
        leave: view.dirty
            ? {
                  title: zh.signout,
                  detail: view.pending ? zh.exitPending : zh.exitDraft,
                  cancel: view.pending ? zh.continueReply : zh.continueChat,
                  action: zh.signout,
                  destructive: true,
              }
            : undefined,
        discard: (target: string | undefined) =>
            target !== data.id && view.modified
                ? { title: zh.leave, detail: zh.discard, cancel: zh.continueChat, action: zh.leave, destructive: true }
                : undefined,
        deletion: {
            title: zh.remove,
            detail: zh.confirmDelete(view.title) + (view.modified ? zh.keepDraft : ""),
            action: zh.confirmRemove,
            destructive: true,
        },
        balance,
    };
}
export type ChatView = ReturnType<typeof chatView>;
export type ChatActions = Pick<
    Chat,
    "open" | "ask" | "add" | "cancel" | "write" | "chooseTool" | "chooseIntent" | "image" | "newChat" | "removeFile"
> & {
    readonly find: Chat["threads"]["find"];
    readonly afterSave: Chat["models"]["afterSave"];
};
