import { lazy, Suspense } from "react";
import { useStore } from "zustand";
import { zh } from "../../shared/locale/zh.ts";
import { Login } from "../components/login.tsx";
import { Workspace } from "../components/workspace.tsx";
import { type Session, sessionView } from "../view-models/session.ts";
import { AdminView } from "./admin.tsx";

const ChatView = lazy(() => import("./chat.tsx").then(({ ChatView }) => ({ default: ChatView })));

export function App({ session, admin }: { readonly session: Session; readonly admin: boolean }) {
    const { screen, error, submitting, loginError, passwordError, logoutError } = sessionView(useStore(session.state));
    const profile = {
        submitting,
        passwordError,
        logoutError,
        password: session.password,
        clearPassword: session.clearPassword,
        logout: session.logout,
    };
    function page() {
        switch (screen.kind) {
            case "checking":
                return <div className="center">{zh.wait}</div>;
            case "login":
                return (
                    <Login
                        admin={admin}
                        message={screen.message}
                        busy={submitting}
                        error={loginError}
                        enter={session.login}
                        clear={session.clearLogin}
                    />
                );
            case "admin":
                return (
                    <AdminView
                        model={screen.workspace}
                        name={screen.user.name}
                        profile={profile}
                        suspended={Boolean(error)}
                    />
                );
            case "chat":
                return (
                    <ChatView
                        key={screen.user.name}
                        model={screen.workspace}
                        label={screen.user.email ?? screen.user.name}
                        profile={profile}
                    />
                );
        }
    }
    return (
        <Workspace error={error && "user" in screen ? zh.checkSession : error} retry={session.current}>
            <Suspense fallback={<div className="center">{zh.wait}</div>}>{page()}</Suspense>
        </Workspace>
    );
}
