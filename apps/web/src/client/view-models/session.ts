import { createStore } from "zustand/vanilla";
import { type Account, account, credentials } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { hasCode, notice, read, request } from "../services/api.ts";
import { type Admin, createAdmin } from "./admin.ts";
import { type Chat, createChat } from "./chat.ts";
import { snapshot } from "./state.ts";

type Screen =
    | { readonly kind: "checking" }
    | { readonly kind: "login"; readonly message: string }
    | { readonly kind: "admin"; readonly user: Extract<Account, { readonly admin: true }>; readonly workspace: Admin }
    | { readonly kind: "chat"; readonly user: Extract<Account, { readonly admin: false }>; readonly workspace: Chat };
type Operation = "login" | "password" | "logout";
type Command =
    | { readonly kind: "idle" }
    | { readonly kind: "running"; readonly operation: Operation; readonly controller: AbortController }
    | { readonly kind: "failed"; readonly operation: Operation; readonly message: string };
type State = { readonly screen: Screen; readonly error: string; readonly command: Command };
const initial = { error: "", command: { kind: "idle" } } as const;
export function sessionView({ screen, error, command }: State) {
    const failure = (op: Operation) => (command.kind === "failed" && command.operation === op ? command.message : "");
    return {
        screen,
        error,
        submitting: command.kind === "running",
        loginError: failure("login"),
        passwordError: failure("password"),
        logoutError: failure("logout"),
    };
}
export function createSession() {
    const state = createStore<State>(() => ({ ...initial, screen: { kind: "checking" } }));
    const { getState: get, setState: set } = state;
    let pending: AbortController | undefined;
    function dismiss(operation: Operation) {
        const { command } = get();
        if (command.kind === "failed" && command.operation === operation) {
            set({ command: { kind: "idle" } });
        }
    }
    let channel: BroadcastChannel | undefined;
    function clear(reason: "session" | "unload" = "session") {
        pending?.abort();
        const { command } = get();
        if (command.kind === "running") {
            command.controller.abort();
        }
        const { screen } = get();
        if ("workspace" in screen) {
            screen.workspace.stop(reason);
        }
    }
    // 主动退出时清除本页草稿。登录过期后仍可找回。
    function discard() {
        const { screen } = get();
        if (screen.kind === "chat") {
            screen.workspace.forget();
        }
    }
    function end(message: string) {
        clear();
        set({ ...initial, screen: { kind: "login", message } });
    }
    function expired() {
        end(zh.sessionEnded);
        channel?.postMessage("session-ended");
    }
    function enter(user: Account) {
        clear();
        if (user.admin) {
            const workspace = createAdmin(user.name);
            set({ ...initial, screen: { kind: "admin", user, workspace } });
            workspace.load();
        } else {
            const workspace = createChat(user.name);
            set({ ...initial, screen: { kind: "chat", user, workspace } });
            workspace.start();
        }
    }
    async function login(form: FormData) {
        if (get().screen.kind !== "login" || get().command.kind === "running") {
            return;
        }
        const input = credentials.safeParse(Object.fromEntries(form));
        if (!input.success) {
            set({ command: { kind: "failed", operation: "login", message: zh.checkCredentials } });
            return;
        }
        const c = new AbortController();
        set({ command: { kind: "running", operation: "login", controller: c } });
        try {
            const user = await read("", "/login", account, c.signal, input.data);
            if (!c.signal.aborted) {
                enter(user);
                channel?.postMessage("login");
            }
        } catch (e) {
            if (!c.signal.aborted) {
                set({ command: { kind: "failed", operation: "login", message: notice(e) } });
            }
        }
    }
    async function change(form?: FormData) {
        const { screen, command } = get();
        const operation = form ? "password" : "logout";
        if (!("user" in screen) || command.kind === "running") {
            return;
        }
        if (form && form.get("newPassword") !== form.get("confirm")) {
            set({ command: { kind: "failed", operation, message: zh.mismatch } });
            return;
        }
        const c = new AbortController();
        set({ command: { kind: "running", operation, controller: c } });
        try {
            const body = form ? { password: form.get("password"), newPassword: form.get("newPassword") } : {};
            await request(screen.user.name, form ? "/password" : "/logout", body, c.signal);
            if (!c.signal.aborted) {
                discard();
                end(form ? zh.passwordChanged : "");
                channel?.postMessage("logout");
            }
        } catch (error) {
            if (!c.signal.aborted) {
                set({ command: { kind: "failed", operation, message: notice(error) } });
            }
        }
    }
    async function current() {
        const { screen } = get();
        if (screen.kind === "login") {
            return;
        }
        const user = "user" in screen ? screen.user : undefined;
        pending?.abort();
        const c = new AbortController();
        pending = c;
        try {
            const result = await read(user?.name ?? "", "/me", account, c.signal);
            if (c.signal.aborted) {
                return;
            }
            if (!user) {
                enter(result);
            } else if (user.name !== result.name || user.admin !== result.admin) {
                expired();
            } else {
                set({ error: "" });
            }
        } catch (e) {
            if (c.signal.aborted) {
                return;
            }
            if (hasCode(e, "login_required") || hasCode(e, "account_changed")) {
                end("");
            } else {
                set({ error: notice(e) });
            }
        }
    }
    function start(reload: () => void) {
        channel = new BroadcastChannel("modelport-login");
        const sync = (event: MessageEvent<unknown>) => {
            if (event.data === "session-ended") {
                end(zh.sessionEnded);
            } else if (event.data === "login" || event.data === "logout") {
                discard();
                clear();
                reload();
            }
        };
        const resume = (e: PageTransitionEvent) => {
            if (e.persisted) {
                reload();
            }
        };
        const focus = () => {
            if ("user" in get().screen) {
                void current();
            }
        };
        channel.addEventListener("message", sync);
        window.addEventListener("session-ended", expired);
        window.addEventListener("pageshow", resume);
        window.addEventListener("focus", focus);
        void current();
        return () => {
            clear("unload");
            channel?.close();
            window.removeEventListener("session-ended", expired);
            window.removeEventListener("pageshow", resume);
            window.removeEventListener("focus", focus);
        };
    }
    return {
        state: snapshot(state),
        start,
        current: () => void current(),
        login: (form: FormData) => void login(form),
        password: (form: FormData) => void change(form),
        logout: () => void change(),
        clearLogin: () => dismiss("login"),
        clearPassword: () => dismiss("password"),
    };
}
export type Session = ReturnType<typeof createSession>;
export type Profile = Pick<Session, "password" | "logout" | "clearPassword"> &
    Pick<ReturnType<typeof sessionView>, "submitting" | "passwordError" | "logoutError">;
