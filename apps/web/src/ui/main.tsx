import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { type Account, account, credentials } from "../contracts/api.mts";
import { zh } from "../locale/zh.mts";
import { Admin } from "./admin.tsx";
import { notice, read, request } from "./api.mts";
import { Chat, warnBeforeLeaving } from "./chat.tsx";
import { Brand, Warning } from "./common.tsx";

const channel = new BroadcastChannel("modelport-login");
function Login({ onLogin, ended }: { onLogin: (user: Account) => void; ended: boolean }) {
    const [busy, setBusy] = useState(false),
        [error, fail] = useState("");
    const [challenge, change] = useState<{ name: string; password: string }>();
    async function enter(form: HTMLFormElement) {
        const data = new FormData(form);
        if (challenge && data.get("newPassword") !== data.get("confirm")) {
            fail(zh.mismatch);
            return;
        }
        const input = credentials.safeParse(
            challenge ? { ...challenge, newPassword: data.get("newPassword") } : Object.fromEntries(data),
        );
        if (!input.success) {
            fail(challenge ? zh.invalidPassword : zh.checkCredentials);
            return;
        }
        setBusy(true);
        fail("");
        try {
            const res = await request("", "/login", input.data);
            const result: unknown = await res.json();
            if (z.object({ change: z.literal(true) }).safeParse(result).success) {
                change(input.data);
                reveal(false);
                return;
            }
            onLogin(account.parse(result));
            channel.postMessage("login");
        } catch (e) {
            fail(notice(e));
        } finally {
            setBusy(false);
        }
    }
    const [visible, reveal] = useState(false);
    const admin = location.pathname === "/admin";
    return (
        <main className="login">
            <Brand />
            <div className="print" aria-hidden="true" />
            <div className="panel">
                <form
                    key={challenge ? "new" : "start"}
                    onInput={() => fail("")}
                    onSubmit={(e) => {
                        e.preventDefault();
                        void enter(e.currentTarget);
                    }}
                >
                    <h1>{challenge ? zh.firstLogin : admin ? zh.adminTitle : zh.title}</h1>
                    <p role={ended ? "status" : undefined}>
                        {challenge ? zh.firstHelp : ended ? zh.sessionEnded : admin ? zh.adminIntro : zh.intro}
                    </p>
                    {challenge ? (
                        <>
                            <label htmlFor="new">{zh.choosePassword}</label>
                            <div className="control">
                                <input
                                    name="newPassword"
                                    id="new"
                                    type="password"
                                    autoComplete="new-password"
                                    placeholder={zh.passRule}
                                    minLength={12}
                                    maxLength={128}
                                    required
                                />
                            </div>
                            <label htmlFor="confirm">{zh.confirmPassword}</label>
                            <div className="control">
                                <input
                                    name="confirm"
                                    id="confirm"
                                    type="password"
                                    autoComplete="new-password"
                                    minLength={12}
                                    maxLength={128}
                                    required
                                />
                            </div>
                        </>
                    ) : (
                        <>
                            <label htmlFor="account">{admin ? zh.name : zh.email}</label>
                            <div className="control">
                                <input
                                    id="account"
                                    name="name"
                                    autoComplete="username"
                                    autoCapitalize="none"
                                    spellCheck={false}
                                    defaultValue={admin ? "admin" : ""}
                                    required
                                    type={admin ? "text" : "email"}
                                    readOnly={admin}
                                    maxLength={254}
                                    placeholder={admin ? zh.signPrompt : "name@example.com"}
                                />
                            </div>
                            <label htmlFor="password">{zh.password}</label>
                            <div className="control">
                                <input
                                    id="password"
                                    name="password"
                                    type={visible ? "text" : "password"}
                                    required
                                    maxLength={128}
                                    autoComplete="current-password"
                                    placeholder={zh.passPrompt}
                                />
                                <button
                                    type="button"
                                    className="icon"
                                    aria-label={visible ? zh.hidePass : zh.showPass}
                                    onClick={() => reveal((x) => !x)}
                                >
                                    {visible ? <EyeOff /> : <Eye />}
                                </button>
                            </div>
                        </>
                    )}
                    <Warning message={error} />
                    <button className="solid" disabled={busy} type="submit">
                        {busy ? zh.signing : challenge ? zh.firstLogin : zh.login}
                        <ArrowRight />
                    </button>
                    {challenge && (
                        <button
                            type="button"
                            className="backLogin"
                            disabled={busy}
                            onClick={() => {
                                change(undefined);
                                fail("");
                            }}
                        >
                            {zh.goBack}
                        </button>
                    )}
                </form>
            </div>
        </main>
    );
}
function App() {
    const [user, setUser] = useState<Account | null>(),
        [ended, markEnded] = useState(false),
        [error, fail] = useState("");
    const retry = useRef<() => void>(null);
    const workspace = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (error) {
            // 隐藏工作区不会解除模态锁。取消当前对话框，避免挡住重新连接按钮。
            for (const dialog of workspace.current?.querySelectorAll<HTMLDialogElement>("dialog[open]") ?? []) {
                dialog.close("cancel");
            }
        }
    }, [error]);
    useEffect(() => {
        if (user === null || user?.admin) {
            window.history.replaceState(null, "");
        }
        let pending: AbortController | undefined;
        function reset() {
            window.removeEventListener("beforeunload", warnBeforeLeaving);
            location.reload();
        }
        function endSession(expired: boolean) {
            pending?.abort();
            markEnded(expired);
            fail("");
            setUser(null);
        }
        function out(event?: Event) {
            const expired = event?.type !== "signed-out";
            endSession(expired);
            channel.postMessage(expired ? "session-ended" : "logout");
        }
        function sync(event: MessageEvent<unknown>) {
            if (event.data === "session-ended") {
                endSession(true);
            } else {
                reset();
            }
        }
        function resume(event: PageTransitionEvent) {
            if (event.persisted) {
                reset();
            }
        }
        const current = () => {
            pending?.abort();
            const controller = new AbortController();
            pending = controller;
            void read(user?.name ?? "", "/me", account, controller.signal)
                .then((result) => {
                    if (controller.signal.aborted) {
                        return;
                    }
                    if (user && (result.name !== user.name || result.admin !== user.admin)) {
                        out();
                        return;
                    }
                    fail("");
                    if (!user) {
                        setUser(result);
                    }
                })
                .catch((e) => {
                    if (!controller.signal.aborted) {
                        if (e instanceof Error && (e.message === "login_required" || e.message === "account_changed")) {
                            fail("");
                            setUser(null);
                        } else {
                            fail(notice(e));
                        }
                    }
                });
        };
        retry.current = current;
        if (user === undefined) {
            current();
        }
        window.addEventListener("signed-out", out);
        window.addEventListener("session-ended", out);
        window.addEventListener("pageshow", resume);
        if (user) {
            window.addEventListener("focus", current);
        }
        channel.addEventListener("message", sync);
        return () => {
            retry.current = null;
            pending?.abort();
            window.removeEventListener("signed-out", out);
            window.removeEventListener("session-ended", out);
            window.removeEventListener("pageshow", resume);
            window.removeEventListener("focus", current);
            channel.removeEventListener("message", sync);
        };
    }, [user]);
    // 复核暂时失败时只隐藏工作区。会话失效时仍卸载并丢弃私有内容。
    return (
        <>
            {error && (
                <main className="center">
                    <Warning message={user ? zh.checkSession : error} />
                    <button className="solid" type="button" onClick={() => retry.current?.()}>
                        {zh.reconnect}
                    </button>
                </main>
            )}
            <div ref={workspace} hidden={Boolean(error)} inert={Boolean(error)}>
                {user === undefined ? (
                    <div className="center">{zh.wait}</div>
                ) : !user ? (
                    <Login onLogin={setUser} ended={ended} />
                ) : user.admin ? (
                    <Admin name={user.name} />
                ) : (
                    <Chat key={user.name} name={user.name} label={user.email ?? user.name} />
                )}
            </div>
        </>
    );
}
const root = document.getElementById("root");
if (root) {
    createRoot(root).render(<App />);
}
