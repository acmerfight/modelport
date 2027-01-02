import { createStore } from "zustand/vanilla";
import {
    type Attachment,
    attachmentLimit,
    attachments,
    type EarlierFiles,
    history,
    type Mode,
    messageLimit,
    mode,
    offeredEffort,
    stopped as stoppedResult,
    suggestedTitle,
    type Turn,
    titleLimit,
    turnLimit,
} from "../../shared/contracts/api.ts";
import { conversationTitle, errors, zh } from "../../shared/locale/zh.ts";
import { hasCode, notice, online, read, receive, request } from "../services/api.ts";
import { draftStorage } from "../services/drafts.ts";
import { measured, prepare } from "../services/media.ts";
import { MediaError } from "../services/media-error.ts";
import { sidebarPreference } from "../services/preferences.ts";
import { type ReadingPlace, readingPlaces } from "../services/reading.ts";
import { balanceView, createBalance } from "./balance.ts";
import { type Draft, describeDraft, emptyDraft, type ImageChoice, suggestions } from "./draft.ts";
import { createModels, type ModelState, modelView, selectedModel } from "./models.ts";
import { chatAddress, chatAt } from "./route.ts";
import { snapshot } from "./state.ts";
import { createThreads } from "./threads.ts";
import {
    agree,
    carry,
    choose,
    earlierFiles,
    forgetChat,
    joined,
    keep,
    type Shelf,
    type Upload,
    uploadsOf,
} from "./uploads.ts";

type Work =
    | { readonly kind: "idle" }
    | { readonly kind: "reading"; readonly controller: AbortController; readonly message: string }
    | {
          readonly kind: "sending";
          readonly stop: () => void;
          readonly pending: Turn;
          readonly uploads: readonly Upload[];
          readonly activity: string;
          readonly since: number;
          // 输入框里的下一条。回答完成后自动发送，继续编辑或停止就取消。
          readonly queued: boolean;
          readonly regenerating: boolean;
      };
type Recovery = "changed" | { readonly question: string; readonly text: string; readonly draft: Draft["draft"] };
type ChatState = Draft & {
    readonly id: string;
    readonly rows: readonly Turn[];
    readonly work: Work;
    readonly recovery: Recovery | undefined;
    // 修改末轮提问时暂存原草稿。取消修改后放回输入框。
    readonly shelved: Draft | undefined;
    readonly stopped: boolean;
    readonly error: string;
};
// 生成属于发起它的对话。切换对话只改变正在查看的编号，不影响其他对话的草稿和回答。
type Desk = {
    readonly active: string;
    readonly chats: ReadonlyMap<string, ChatState>;
    readonly opening: { readonly controller: AbortController; readonly target: string } | undefined;
    readonly collapsed: boolean;
    // 在后台生成完、还没打开看过的对话。
    readonly unread: ReadonlySet<string>;
    // 已从列表移除的对话。可撤销期间还没有通知服务端。
    readonly removed: ReadonlySet<string>;
    readonly removal: Removal | undefined;
    // 已发送附件的内容。只在本页保留，用于查看、追问、修改和重新生成。
    readonly shelf: Shelf;
    // 读屏只播报这句结果，不朗读生成中的正文。编号让相同的结果也能再次提醒。
    readonly finished: { readonly count: number; readonly message: string };
};
type Removal = { readonly id: string; readonly title: string; readonly revision: number; readonly until: number };
const undoMs = 10000;
const undoHeldMs = 20000;
const undoReleasedMs = 3000;
const pasteLimit = 48000;
// 剪贴板里的截图总叫 image.png。重名时自动编号，不让用户先去改文件名。
function uniqueName(name: string, taken: readonly string[]) {
    const dot = name.lastIndexOf(".");
    const [stem, suffix] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let next = name;
    for (let count = 2; taken.includes(next); count++) {
        next = `${stem} (${count})${suffix}`;
    }
    return next;
}
type Message = {
    readonly question: string;
    readonly uploads: readonly Upload[];
    readonly earlier: EarlierFiles;
    readonly tool: Mode;
    readonly draft: Draft | undefined;
    readonly replace: boolean;
};

function emptyChat(id: string, text = ""): ChatState {
    return {
        ...emptyDraft(),
        text,
        id,
        rows: [],
        work: { kind: "idle" },
        recovery: undefined,
        shelved: undefined,
        stopped: false,
        error: "",
    };
}
const sending = (chat: ChatState) => chat.work.kind === "sending";
const unsent = (chat: ChatState) => !chat.rows.length && !sending(chat);
const drafted = (chat: ChatState) => Boolean(chat.text.trim() || chat.draft.length || chat.shelved);
function named(chat: ChatState) {
    const first = chat.work.kind === "sending" && !chat.rows.length ? chat.work.pending : chat.rows[0];
    return first ? conversationTitle(first.question, first.files?.[0]?.name) : undefined;
}
const queued = ({ work }: ChatState) => work.kind === "sending" && work.queued;
// 排队的前提是草稿没有变。草稿一改就取消，避免写到一半时被发出去。
function unqueue(chat: ChatState): ChatState {
    return chat.work.kind === "sending" ? { ...chat, work: { ...chat.work, queued: false } } : chat;
}
function activeChat({ active, chats }: Desk) {
    return chats.get(active) ?? emptyChat(active);
}

function describe(desk: Desk, models: ModelState, inactive: string) {
    const chat = activeChat(desk);
    const { work, recovery } = chat;
    const pending = work.kind === "sending" ? work.pending : undefined;
    const context = chat.shelved ? chat.rows.slice(0, -1) : chat.rows;
    const last = chat.rows.at(-1);
    const title = named(chat);
    const selection = selectedModel(models, last?.model ?? undefined);
    const uploads = uploadsOf(desk.shelf, chat.id);
    const draft =
        work.kind === "sending"
            ? describeDraft(
                  chat,
                  [...chat.rows.slice(0, work.pending.seq), work.pending],
                  joined(uploads, work.pending.seq, work.uploads),
                  selection.model,
                  !title,
              )
            : describeDraft(chat, context, uploads, selection.model, !title);
    const busy = Boolean(desk.opening);
    const locked = busy || work.kind !== "idle";
    const allowed = Boolean(selection.selected && !inactive && !recovery && !busy);
    const sendable = allowed && !locked;
    const all = [...desk.chats.values()];
    return {
        ...selection,
        ...draft,
        // 替换末轮时先隐藏旧回答。新回答未完成就恢复显示。
        rows: pending ? chat.rows.slice(0, pending.seq) : chat.rows,
        pending,
        uploads,
        sending: work.kind === "sending" ? work.uploads : [],
        title,
        modified: drafted(chat),
        locked,
        empty: !title,
        busy,
        editing: Boolean(chat.shelved),
        revisable: Boolean(last && sendable && !chat.shelved),
        regenerable: Boolean(last && sendable && !chat.shelved && (uploads.has(last.seq) || !last.files?.length)),
        processing: work.kind === "reading" ? work.message : "",
        activity: work.kind === "sending" ? work.activity : "",
        since: work.kind === "sending" ? work.since : undefined,
        queued: queued(chat),
        regenerating: work.kind === "sending" && work.regenerating,
        queueable: Boolean(pending && allowed && !queued(chat) && pending.seq + 1 < turnLimit && draft.sendable),
        running: all.filter(sending).map((item) => ({ id: item.id, title: named(item) ?? zh.newChat })),
        unsaved: all.some((item) => item.draft.length > 0 || item.work.kind !== "idle"),
        dirty: all.some((item) => drafted(item) || item.work.kind !== "idle"),
        ready: Boolean(sendable && context.length < turnLimit && draft.sendable),
    };
}
export function createChat(name: string) {
    const state = createStore<Desk>(() => ({
        active: "",
        chats: new Map(),
        opening: undefined,
        collapsed: false,
        unread: new Set(),
        removed: new Set(),
        removal: undefined,
        shelf: new Map(),
        finished: { count: 0, message: "" },
    }));
    const models = createModels(name);
    const balance = createBalance(name, "/usage");
    const threads = createThreads(name);
    const storage = draftStorage(name);
    const places = readingPlaces(name);
    const lifetime = new AbortController();
    const { getState: get, setState: set } = state;
    let texts: ReadonlyMap<string, string> = new Map();
    let undoTimer: ReturnType<typeof setTimeout> | undefined;
    // 成员改过名的对话不再采用自动标题，晚到的结果也不能覆盖。
    const chosen = new Set<string>();
    const current = () => activeChat(get());
    function refresh() {
        balance.reload();
        threads.reload();
    }
    function put(chat: ChatState) {
        set(({ chats }) => ({ chats: new Map(chats).set(chat.id, chat) }));
    }
    function update(id: string, change: (chat: ChatState) => ChatState) {
        const chat = get().chats.get(id);
        if (chat) {
            put(change(chat));
        }
    }
    // 新对话发送前没有稳定编号，共用空键。发送中的问题也要保存，刷新中断后能找回。
    function persist() {
        const { chats } = get();
        const next = new Map([...texts].filter(([key]) => key && !chats.has(key)));
        for (const { id, rows, work, text, shelved } of chats.values()) {
            const asked = work.kind === "sending" && work.pending.seq === rows.length ? work.pending.question : "";
            const key = rows.length ? id : "";
            const value = [next.get(key), asked, (shelved?.text ?? text).trim()].filter(Boolean).join("\n\n");
            if (value) {
                next.set(key, value);
            }
        }
        texts = next;
        storage.write(next);
    }
    // 主动退出时清除草稿和对话地址。登录过期后仍可找回。
    function forget() {
        texts = new Map();
        storage.write(texts);
        places.clear();
        window.history.replaceState(null, "", chatAddress(undefined));
    }
    function address(push: boolean) {
        const { id, rows } = current();
        const path = chatAddress(rows.length ? id : undefined);
        if (path !== window.location.pathname) {
            if (push) {
                window.history.pushState(null, "", path);
            } else {
                window.history.replaceState(null, "", path);
            }
        }
    }
    // 离开后只保留仍在处理或有草稿的对话，其余内容以服务端为准。
    function show(id: string, push = true) {
        set(({ chats, unread, finished }) => ({
            active: id,
            finished: { ...finished, message: "" },
            unread: new Set([...unread].filter((key) => key !== id)),
            chats: new Map(
                [...chats].filter(([key, chat]) => key === id || chat.work.kind !== "idle" || drafted(chat)),
            ),
        }));
        address(push);
    }
    function start() {
        texts = storage.read();
        set({ collapsed: sidebarPreference.read() });
        const target = chatAt(window.location.pathname);
        put(emptyChat(crypto.randomUUID(), texts.get("")));
        set(({ chats }) => ({ active: [...chats.keys()][0] ?? "" }));
        window.addEventListener("popstate", travel);
        models.reload();
        refresh();
        if (target) {
            void open(target, false);
        }
    }
    function travel() {
        const target = chatAt(window.location.pathname);
        if (target) {
            void open(target, false);
        } else {
            newChat(false);
        }
    }
    function stop(reason: "session" | "unload") {
        window.removeEventListener("popstate", travel);
        if (reason === "unload") {
            void settleRemoval(true);
        }
        clearTimeout(undoTimer);
        lifetime.abort();
        get().opening?.controller.abort();
        places.save();
        for (const { work } of get().chats.values()) {
            if (work.kind === "reading") {
                work.controller.abort();
            }
        }
        threads.stop();
        models.stop(reason);
        balance.stop();
        set({ shelf: new Map() });
    }
    function newChat(push = true) {
        const { opening, chats } = get();
        opening?.controller.abort();
        set({ opening: undefined });
        const blank = [...chats.values()].find(unsent) ?? emptyChat(crypto.randomUUID());
        put(blank);
        show(blank.id, push);
        threads.find("");
    }
    async function navigate<T>(target: string, task: (signal: AbortSignal) => Promise<T>) {
        get().opening?.controller.abort();
        const c = new AbortController();
        const opening = { controller: c, target };
        set({ opening });
        try {
            return await task(AbortSignal.any([c.signal, lifetime.signal]));
        } finally {
            if (get().opening === opening) {
                set({ opening: undefined });
            }
        }
    }
    function open(target: string, push = true) {
        return navigate(target, async (signal) => {
            const parked = get().chats.get(target);
            if (parked && sending(parked)) {
                show(target, push);
                return parked.rows;
            }
            const origin = get().active;
            const syncing = target === origin && Boolean(parked?.recovery);
            if (get().removed.has(target)) {
                address(false);
                update(origin, (chat) => ({ ...chat, error: errors.missing }));
                return;
            }
            try {
                const turns = await read(name, "/chats/" + target, history, signal);
                signal.throwIfAborted();
                reconcile(target, turns, syncing);
                show(target, push);
                return turns;
            } catch (e) {
                if (signal.aborted) {
                    return;
                }
                if (syncing && parked && hasCode(e, "missing")) {
                    relocate(parked);
                    return [];
                }
                // 地址指向的对话不可用时留在原处，地址也要一起还原。
                address(false);
                update(origin, (chat) => ({ ...chat, error: notice(e) }));
                return;
            } finally {
                if (syncing && !signal.aborted) {
                    refresh();
                }
            }
        });
    }
    function reconcile(target: string, turns: readonly Turn[], syncing: boolean) {
        const last = turns.at(-1);
        // 刷新打断的问题若已有回答，就不再放回输入框。
        const text = texts.get(target);
        const chat = get().chats.get(target) ?? emptyChat(target, text === last?.question ? "" : text);
        const { rows, recovery, shelved } = chat;
        // 首轮编号由本页独占，替换末轮后回答必然不同。普通追问可能来自其他设备，不能据此清空草稿。
        const answered =
            recovery !== undefined &&
            typeof recovery !== "string" &&
            recovery.draft === chat.draft &&
            recovery.text === chat.text &&
            recovery.question === last?.question &&
            (!rows.length || (shelved !== undefined && last.answer !== rows.at(-1)?.answer));
        const unchanged = turns.length === rows.length && last?.answer === rows.at(-1)?.answer;
        set(({ shelf }) => ({
            shelf: agree(answered && last ? keep(shelf, target, last.seq, chat.draft) : shelf, target, turns),
        }));
        put({
            ...chat,
            ...(answered ? (shelved ?? emptyDraft()) : {}),
            shelved: answered ? undefined : shelved,
            rows: turns,
            recovery: undefined,
            stopped: false,
            error: syncing && unchanged ? zh.noNewReply : "",
        });
        persist();
    }
    // 对话已在别处删除。草稿移到新编号，避免写回已删除的对话。
    function relocate(chat: ChatState) {
        const id = chat.rows.length ? crypto.randomUUID() : chat.id;
        const next = {
            ...emptyChat(id),
            text: chat.text,
            draft: chat.draft,
            intent: chat.intent,
            selection: chat.selection,
            error: chat.rows.length ? zh.deletedDraft : zh.noNewReply,
        };
        set(({ chats, shelf }) => ({
            active: id,
            chats: new Map([...chats].filter(([key, item]) => key !== chat.id && !unsent(item))).set(id, next),
            shelf: forgetChat(shelf, chat.id),
        }));
        persist();
        address(false);
    }
    // 先从界面移除，撤销期过后再永久删除。服务端不留回收站副本。
    function remove() {
        const chat = current();
        const { id, rows, text, draft, intent, selection, work } = chat;
        if (work.kind !== "idle" || !rows.length) {
            return;
        }
        void settleRemoval();
        const blank = [...get().chats.values()].find(unsent) ?? emptyChat(crypto.randomUUID());
        const keep = !chat.shelved && !drafted(blank) && drafted(chat);
        const next = keep ? { ...blank, text, draft, intent, selection } : blank;
        const title = threads.state.getState().names.get(id) ?? named(chat) ?? zh.newChat;
        set(({ chats, removed }) => ({
            active: next.id,
            chats: new Map([...chats].filter(([key]) => key !== id)).set(next.id, next),
            removed: new Set(removed).add(id),
            removal: { id, title, revision: rows.length, until: Date.now() + undoMs },
        }));
        texts = new Map([...texts].filter(([key]) => key !== id));
        persist();
        address(false);
        holdRemoval(false);
    }
    // 准备点撤销时多留一会儿，离开后接着计时。始终有期限，鼠标停着不动也会消失。
    function holdRemoval(held: boolean) {
        const { removal } = get();
        clearTimeout(undoTimer);
        if (removal) {
            const rest = Math.max(removal.until - Date.now(), held ? undoHeldMs : undoReleasedMs);
            undoTimer = setTimeout(() => void settleRemoval(), rest);
        }
    }
    function restore(id: string) {
        set(({ removed }) => ({ removed: new Set([...removed].filter((item) => item !== id)) }));
    }
    async function undo() {
        const { removal } = get();
        if (removal) {
            clearTimeout(undoTimer);
            set({ removal: undefined });
            restore(removal.id);
            return open(removal.id);
        }
        return undefined;
    }
    async function settleRemoval(keepalive = false) {
        const { removal } = get();
        clearTimeout(undoTimer);
        if (!removal) {
            return;
        }
        set({ removal: undefined });
        const { id, title, revision } = removal;
        const signal = keepalive ? AbortSignal.timeout(5000) : lifetime.signal;
        try {
            await request(name, "/chats/" + id + "?revision=" + revision, undefined, signal, {
                remove: true,
                keepalive,
            });
            set(({ shelf }) => ({ shelf: forgetChat(shelf, id) }));
        } catch (e) {
            if (!lifetime.signal.aborted && !hasCode(e, "missing")) {
                restore(id);
                const error = hasCode(e, "changed") ? zh.deleteConflict(title) : notice(e);
                update(get().active, (chat) => ({ ...chat, error }));
                threads.reload();
            }
        }
    }
    async function rename(title: string) {
        const chat = current();
        const automatic = named(chat);
        if (!chat.rows.length || !automatic) {
            return;
        }
        const previous = threads.state.getState().names.get(chat.id) ?? automatic;
        const next = title.trim();
        if (next === previous) {
            return;
        }
        const renamed = chosen.has(chat.id);
        chosen.add(chat.id);
        threads.name(chat.id, next || automatic);
        try {
            await request(name, "/chats/" + chat.id, { title: next }, lifetime.signal);
            if (!next) {
                // 自动标题由服务端保存，清空后重新读取。
                chosen.delete(chat.id);
                threads.reload();
            }
        } catch (e) {
            if (!lifetime.signal.aborted) {
                if (!renamed) {
                    chosen.delete(chat.id);
                }
                threads.name(chat.id, previous);
                update(chat.id, (item) => ({ ...item, error: notice(e) }));
            }
        }
    }
    // 只为第一条完整回答请求标题。服务端保证同一问题只生成并扣费一次。
    async function entitle(id: string) {
        const rows = get().chats.get(id)?.rows ?? [];
        if (chosen.has(id) || rows.at(-1)?.stopped || rows.filter((row) => !row.stopped).length !== 1) {
            return;
        }
        const reply = await read(name, `/chats/${id}/title`, suggestedTitle, lifetime.signal, {}).catch(() => null);
        if (reply?.title && !chosen.has(id) && !lifetime.signal.aborted) {
            threads.name(id, reply.title);
            refresh();
        }
    }
    function collapse(collapsed: boolean) {
        set({ collapsed });
        sidebarPreference.write(collapsed);
    }
    async function add(items: readonly File[], reference?: ImageChoice) {
        const { id, draft, work } = current();
        if (!items.length || work.kind !== "idle") {
            return;
        }
        if (reference && draft.some((item) => item.imageId === reference.id)) {
            update(id, (chat) => ({ ...chat, selection: reference, error: "" }));
            return;
        }
        if (items.length + draft.length > attachmentLimit) {
            update(id, (chat) => ({ ...chat, error: zh.fileTooMany }));
            return;
        }
        const c = new AbortController();
        const progress = (message: string) => {
            if (!c.signal.aborted) {
                update(id, (chat) => ({ ...chat, work: { kind: "reading", controller: c, message } }));
            }
        };
        update(id, (chat) => ({ ...chat, error: "" }));
        progress(zh.reading);
        try {
            const all = [...draft];
            for (const item of items) {
                const { file, detail } = await prepare(item, c.signal, progress);
                const names = all.map((other) => other.file.name);
                const named = { ...file, name: uniqueName(file.name, names) };
                all.push({ ...measured(named, detail), imageId: reference?.id });
                c.signal.throwIfAborted();
            }
            if (!attachments.safeParse(all.map((item) => item.file)).success) {
                update(id, (chat) => ({ ...chat, error: zh.fileTooMany }));
                return;
            }
            update(id, (chat) => ({
                ...chat,
                draft: all,
                ...(reference ? { selection: reference, intent: undefined } : {}),
            }));
        } catch (error) {
            if (!c.signal.aborted) {
                const message = error instanceof MediaError ? zh[error.code] : zh.cannotRead;
                update(id, (chat) => ({ ...chat, error: message }));
            }
        } finally {
            if (!lifetime.signal.aborted) {
                update(id, (chat) => ({ ...chat, work: { kind: "idle" } }));
            }
        }
    }
    function cancel() {
        const { work } = current();
        if (work.kind === "reading") {
            work.controller.abort("stop");
        } else if (work.kind === "sending") {
            work.stop();
        }
    }
    // 排队的消息可能属于后台对话，资格按它自己的对话计算，不受正在打开哪段对话影响。
    function eligible(id = get().active) {
        const usage = balanceView(balance.state.getState(), balance.reload);
        const desk = get();
        const opening = id === desk.active ? desk.opening : undefined;
        return describe({ ...desk, active: id, opening }, models.state.getState(), usage.inactive);
    }
    // 已知断网时不发送，避免误报结果不确定。
    function reachable(id = get().active) {
        if (!online()) {
            update(id, (chat) => ({ ...chat, error: zh.offline }));
        }
        return online();
    }
    async function ask(id = get().active) {
        const { ready, question, carried, tool, editing } = eligible(id);
        const chat = get().chats.get(id);
        if (chat && ready && reachable(id)) {
            const { text, draft, intent, selection } = chat;
            await generate(chat, {
                question,
                uploads: draft,
                earlier: earlierFiles(carried),
                tool,
                replace: editing,
                draft: { text, draft, intent, selection },
            });
        }
    }
    // 生成中先排队，回答完成后再发。每段对话只排一条。
    function queue() {
        if (eligible().queueable) {
            update(get().active, (chat) =>
                chat.work.kind === "sending" ? { ...chat, error: "", work: { ...chat.work, queued: true } } : chat,
            );
        }
    }
    async function regenerate() {
        const chat = current();
        const { rows } = chat;
        const last = rows.at(-1);
        const { regenerable, model } = eligible();
        if (last && regenerable && reachable()) {
            const searched = last.sources?.length || last.references?.length;
            const tool = last.image ? "image" : searched ? "search" : "auto";
            const sent = uploadsOf(get().shelf, chat.id);
            const uploads = sent.get(last.seq)?.items ?? [];
            await generate(chat, {
                question: last.question,
                uploads,
                earlier: earlierFiles(carry(sent, rows.slice(0, -1), uploads, model?.images !== false)),
                tool,
                replace: true,
                draft: undefined,
            });
        }
    }
    async function generate(origin: ChatState, { question, uploads, earlier, tool, replace, draft }: Message) {
        const { selected, level } = eligible(origin.id);
        const since = Date.now();
        const { id, shelved } = origin;
        const kept = replace ? origin.rows.slice(0, -1) : origin.rows;
        const transport = new AbortController();
        const signal = AbortSignal.any([transport.signal, lifetime.signal]);
        const halted = Promise.withResolvers<"stopped">();
        const files = uploads.map((item) => item.file);
        const attempt = { id, revision: kept.length, request_id: crypto.randomUUID() };
        const base = {
            seq: kept.length,
            question,
            model: selected,
            files: files.map(({ name, kind }) => ({ name, kind })),
        };
        let answer = "";
        let frozen = false;
        let next = false;
        let completed = false;
        function preview(activity: string) {
            if (!signal.aborted) {
                const work = {
                    kind: "sending",
                    stop: halt,
                    pending: { ...base, answer },
                    uploads,
                    activity,
                    since,
                    regenerating: replace && !draft,
                } as const;
                update(id, (chat) => ({ ...chat, work: { ...work, queued: !frozen && queued(chat) } }));
            }
        }
        function halt() {
            if (!frozen) {
                frozen = true;
                preview(zh.stopping);
                halted.resolve("stopped");
            }
        }
        // 生成期间可以继续写下一条。完成后只更新对话记录，不动新草稿。
        function complete(rows: readonly Turn[]) {
            const chat = get().chats.get(id);
            next = Boolean(!frozen && chat && queued(chat));
            completed = true;
            set(({ shelf }) => ({ shelf: agree(keep(shelf, id, kept.length, uploads), id, rows) }));
            update(id, (chat) => ({
                ...chat,
                rows,
                work: { kind: "idle" },
                recovery: undefined,
                error: "",
                stopped: false,
            }));
            persist();
            const away = get().active !== id;
            const title = (chat && (threads.state.getState().names.get(id) ?? named(chat))) ?? zh.newChat;
            const message = rows.at(-1)?.stopped ? zh.stoppedReply : away ? zh.answeredIn(title) : zh.answered;
            set(({ unread, finished }) => ({
                unread: away ? new Set(unread).add(id) : unread,
                finished: { count: finished.count + 1, message },
            }));
            if (away) {
                // 没看过的回答从提问读起，不落在末尾。
                places.write(id, { seq: kept.length, offset: 0 });
            } else {
                address(false);
            }
        }
        function fail(change: Pick<ChatState, "error" | "recovery" | "stopped">) {
            update(id, (chat) => {
                const next = { ...chat, ...change, work: { kind: "idle" } } as const;
                if (!draft) {
                    return next;
                }
                if (replace) {
                    const { text, draft: files, intent, selection } = chat;
                    return { ...next, ...draft, shelved: { text, draft: files, intent, selection } };
                }
                // 等待时写下的文字接在原问题后面，两份内容都不丢。
                return { ...next, ...draft, text: [draft.text, chat.text.trim()].filter(Boolean).join("\n\n") };
            });
            persist();
        }
        const plain = { error: "", recovery: undefined, stopped: false };
        const recovery = draft ? { question, text: draft.text, draft: draft.draft } : ("changed" as const);
        const uncertain = { ...plain, recovery };
        async function settleStop() {
            try {
                const timeout = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]);
                const { kept: saved } = await read(name, "/chats/cancel", stoppedResult, timeout, {
                    ...attempt,
                    answer,
                });
                if (saved) {
                    complete([...kept, { ...base, answer, stopped: true }]);
                } else {
                    fail({ ...plain, stopped: Boolean(draft) });
                }
            } catch (e) {
                if (lifetime.signal.aborted) {
                    return;
                }
                // 停止晚于完成时，直接取回已保存的回答。
                const turns = hasCode(e, "changed")
                    ? await read(name, "/chats/" + id, history, lifetime.signal).catch(() => [])
                    : [];
                if (turns.length === kept.length + 1 && turns.at(-1)?.question === question) {
                    complete(turns);
                } else if (!lifetime.signal.aborted) {
                    fail(uncertain);
                }
            } finally {
                transport.abort();
            }
        }
        update(id, (chat) => ({
            ...chat,
            ...plain,
            ...(draft ? (shelved ?? emptyDraft()) : {}),
            shelved: draft ? undefined : chat.shelved,
        }));
        set(({ finished }) => ({ finished: { ...finished, message: "" } }));
        preview("");
        persist();
        try {
            const reply = receive(
                name,
                attempt.request_id,
                {
                    id,
                    revision: kept.length,
                    replace,
                    mode: tool,
                    text: question,
                    model: selected,
                    reasoning_effort: level,
                    files,
                    earlier: earlier.length ? earlier : undefined,
                },
                signal,
                (delta) => {
                    if (!frozen) {
                        answer += delta;
                        preview("");
                    }
                },
                (value) => {
                    if (!frozen) {
                        preview(value === "searching" ? zh.webSearching : zh.drawing);
                    }
                },
            );
            const result = await Promise.race([reply, halted.promise]);
            if (result === "stopped") {
                reply.catch(() => undefined);
                await settleStop();
            } else {
                complete([...kept, { ...base, ...result }]);
            }
        } catch (e) {
            if (lifetime.signal.aborted) {
                return;
            }
            if (hasCode(e, "changed")) {
                fail({ ...plain, recovery: "changed" });
            } else if (
                hasCode(e, "timeout") ||
                hasCode(e, "cancelled") ||
                hasCode(e, "duplicate") ||
                hasCode(e, "interrupted") ||
                hasCode(e, "unavailable")
            ) {
                fail(uncertain);
            } else {
                fail({ ...plain, error: notice(e, tool) });
            }
        } finally {
            if (!lifetime.signal.aborted) {
                refresh();
            }
        }
        if (completed) {
            void entitle(id);
        }
        if (next) {
            await ask(id);
        }
    }
    function revise() {
        const chat = current();
        const last = chat.rows.at(-1);
        if (last && eligible().revisable) {
            const { text, draft, intent, selection } = chat;
            const attached = uploadsOf(get().shelf, chat.id).get(last.seq)?.items ?? [];
            const imageId = attached.find((item) => item.imageId)?.imageId;
            const tool = last.image ? "image" : "auto";
            put({
                ...chat,
                ...emptyDraft(),
                text: last.question,
                draft: attached,
                selection: imageId ? { id: imageId, mode: last.image ? "image" : "chat" } : tool,
                shelved: { text, draft, intent, selection },
                error: "",
                stopped: false,
            });
        }
    }
    function keepOriginal() {
        const chat = current();
        if (chat.shelved && chat.work.kind === "idle") {
            put({ ...chat, ...chat.shelved, shelved: undefined, error: "", recovery: undefined });
        }
    }
    function write(text: string) {
        put({ ...unqueue(current()), text, stopped: false });
        persist();
    }
    // 引用放在已有文字后面，不覆盖草稿。
    function quote(passage: string) {
        const lines = passage.replace(/\n{2,}/g, "\n").split("\n");
        const block = lines.map((line) => "> " + line).join("\n");
        write([current().text.trimEnd(), block].filter(Boolean).join("\n\n") + "\n\n");
    }
    // 粘贴的长文超出单条上限时转成附件。附件也放不下时照常粘贴，由上限提示说明。
    function paste(text: string, kept: number) {
        const fits = kept + text.length <= messageLimit || text.length > pasteLimit;
        if (fits || current().work.kind !== "idle") {
            return false;
        }
        void add([new File([text], zh.pastedFile, { type: "text/plain" })]);
        return true;
    }
    async function image(id: string, signal: AbortSignal) {
        const response = await request(name, "/images/" + id, undefined, AbortSignal.any([signal, lifetime.signal]));
        if (response.headers.get("content-type") !== "image/jpeg") {
            throw new MediaError("cannotRead");
        }
        return response.blob();
    }
    function prefer(change: Parameters<typeof models.prefer>[0]) {
        const { id, rows } = current();
        if (change.model !== selectedModel(models.state.getState(), rows.at(-1)?.model ?? undefined).selected) {
            update(id, (chat) => ({ ...chat, error: "" }));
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
        newChat: () => newChat(),
        open: (target: string) => open(target),
        remove,
        undo,
        holdRemoval,
        rename,
        collapse,
        // 退出前完成删除和偏好保存，避免已删除的对话重新出现。
        afterSave(leave: () => void) {
            void settleRemoval().then(() => models.afterSave(leave));
        },
        cancel,
        ask: () => ask(),
        queue,
        unqueue: () => put(unqueue(current())),
        paste,
        quote,
        place: places.read,
        keepPlace: (id: string, place: ReadingPlace | undefined) => places.write(id, place),
        regenerate,
        revise,
        keepOriginal,
        add,
        image,
        write,
        forget,
        chooseIntent: (intent: Draft["intent"]) => put({ ...unqueue(current()), intent }),
        chooseTool(value: string) {
            const selection = mode.safeParse(value);
            const chat = current();
            if (selection.success && chat.work.kind === "idle") {
                put({ ...chat, selection: selection.data, error: "" });
            }
        },
        carry(seq: number, file: string, used: boolean) {
            const { id } = current();
            put(unqueue(current()));
            set(({ shelf }) => ({ shelf: choose(shelf, id, seq, file, used) }));
        },
        removeFile(file: Attachment) {
            const chat = current();
            if (chat.work.kind === "idle") {
                put({ ...chat, draft: chat.draft.filter((x) => x.file !== file), error: "" });
            }
        },
    };
}
export type Chat = ReturnType<typeof createChat>;
export function chatView(
    chat: Chat,
    desk: Desk,
    catalogue: ModelState,
    balance: ReturnType<typeof balanceView>,
    names: ReadonlyMap<string, string>,
) {
    const data = activeChat(desk);
    const view = describe(desk, catalogue, balance.inactive);
    const last = data.rows.at(-1);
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
        title: names.get(data.id) ?? view.title,
        titleLimit,
        collapsed: desk.collapsed,
        removed: desk.removed,
        unread: desk.unread,
        opening: desk.opening?.target,
        finished: desk.finished.count,
        // 生成中播报阶段，结束后播报结果。
        announcement: view.pending ? view.activity || zh.typing : desk.finished.message,
        removal: desk.removal ? zh.removed(desk.removal.title) : "",
        showReplyModels: view.rows.some((turn) => turn.model !== view.selected),
        recovery: data.recovery ? (data.recovery === "changed" ? zh.changedDraft : zh.uncertainReply) : "",
        revisingHint: last?.files?.length && !view.uploads.has(last.seq) ? zh.revisingFiles : zh.revising,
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
                  detail: view.running.length ? zh.exitPending : zh.exitDraft,
                  cancel: view.running.length ? zh.continueReply : zh.continueChat,
                  action: zh.signout,
                  destructive: true,
              }
            : undefined,
        balance,
    };
}
export type ChatView = ReturnType<typeof chatView>;
export type ChatActions = Pick<
    Chat,
    | "open"
    | "remove"
    | "undo"
    | "holdRemoval"
    | "rename"
    | "collapse"
    | "afterSave"
    | "ask"
    | "queue"
    | "unqueue"
    | "paste"
    | "quote"
    | "place"
    | "keepPlace"
    | "regenerate"
    | "revise"
    | "keepOriginal"
    | "add"
    | "cancel"
    | "write"
    | "chooseTool"
    | "chooseIntent"
    | "image"
    | "newChat"
    | "removeFile"
    | "carry"
> & {
    readonly find: Chat["threads"]["find"];
};
