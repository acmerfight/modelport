import { createStore } from "zustand/vanilla";
import { type Account, account, credentials } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { hasCode, notice, read, request } from "../services/api.ts";
import { type Admin, createAdmin } from "./admin.ts";
import { type Chat, createChat } from "./chat.ts";

type Screen =
    | { readonly kind: "checking" }
    | { readonly kind: "login"; readonly message: string }
    | { readonly kind: "admin"; readonly user: Account; readonly workspace: Admin }
    | { readonly kind: "chat"; readonly user: Account; readonly workspace: Chat };
type State = {
    readonly screen: Screen;
    readonly error: string;
    readonly submitting: boolean;
    readonly loginError: string;
    readonly passwordError: string;
    readonly logoutError: string;
};
const initial = { error: "", submitting: false, loginError: "", passwordError: "", logoutError: "" };
export function createSession() {
    const state = createStore<State>(() => ({ ...initial, screen: { kind: "checking" } }));
    const { getState: get, setState: set } = state;
    let pending: AbortController | undefined;
    let mutation: AbortController | undefined;
    let channel: BroadcastChannel | undefined;
    function clear() {
        pending?.abort();
        mutation?.abort();
        const { screen } = get();
        if ("workspace" in screen) {
            screen.workspace.stop();
        }
    }
    function end(message: string) {
        clear();
        window.history.replaceState(null, "");
        set({ ...initial, screen: { kind: "login", message } });
    }
    function expired() {
        end(zh.sessionEnded);
        channel?.postMessage("session-ended");
    }
    function enter(user: Account) {
        clear();
        if (user.admin) {
            window.history.replaceState(null, "");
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
        if (get().submitting) {
            return;
        }
        const input = credentials.safeParse(Object.fromEntries(form));
        if (!input.success) {
            set({ loginError: zh.checkCredentials });
            return;
        }
        const c = new AbortController();
        mutation = c;
        set({ submitting: true, loginError: "" });
        try {
            const user = await read("", "/login", account, c.signal, input.data);
            if (!c.signal.aborted) {
                enter(user);
                channel?.postMessage("login");
            }
        } catch (e) {
            if (!c.signal.aborted) {
                set({ submitting: false, loginError: notice(e) });
            }
        }
    }
    async function change(form?: FormData) {
        const { screen, submitting } = get();
        if (!("user" in screen) || submitting) {
            return;
        }
        if (form && form.get("newPassword") !== form.get("confirm")) {
            set({ passwordError: zh.mismatch });
            return;
        }
        const c = new AbortController();
        mutation = c;
        set({ submitting: true });
        try {
            const body = form ? { password: form.get("password"), newPassword: form.get("newPassword") } : {};
            await request(screen.user.name, form ? "/password" : "/logout", body, c.signal);
            if (!c.signal.aborted) {
                end(form ? zh.passwordChanged : "");
                channel?.postMessage("logout");
            }
        } catch (error) {
            if (!c.signal.aborted) {
                set({
                    submitting: false,
                    ...(form ? { passwordError: notice(error) } : { logoutError: notice(error) }),
                });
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
            clear();
            channel?.close();
            window.removeEventListener("session-ended", expired);
            window.removeEventListener("pageshow", resume);
            window.removeEventListener("focus", focus);
        };
    }
    return {
        state,
        start,
        current: () => void current(),
        login: (form: FormData) => void login(form),
        password: (form: FormData) => void change(form),
        logout: () => void change(),
        clearLogin: () => set({ loginError: "" }),
        clearPassword: () => set({ passwordError: "" }),
    };
}
export type Session = ReturnType<typeof createSession>;
export type Profile = Pick<Session, "password" | "logout" | "clearPassword"> &
    Pick<State, "submitting" | "passwordError" | "logoutError">;
