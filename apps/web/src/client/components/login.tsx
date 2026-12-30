import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { setupText, zh } from "../../shared/locale/zh.ts";
import { Brand } from "./common.tsx";

type Props = {
    readonly message: string;
    readonly busy: boolean;
    readonly error: string;
    readonly admin: boolean;
    readonly clear: () => void;
    readonly enter: (form: FormData) => void;
};
export function Login({ admin, message, busy, error, clear, enter }: Props) {
    const [visible, reveal] = useState(false);
    const password = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (
            error &&
            (document.activeElement === document.body || document.activeElement instanceof HTMLButtonElement)
        ) {
            password.current?.focus();
        }
    }, [error]);
    return (
        <main className="login">
            <Brand />
            <div className="print" aria-hidden="true" />
            <div className="panel">
                <form
                    onInput={() => clear()}
                    onSubmit={(e) => {
                        e.preventDefault();
                        reveal(false);
                        enter(new FormData(e.currentTarget));
                    }}
                >
                    <h1>{admin ? zh.adminTitle : zh.title}</h1>
                    <p id="login-help" role={error ? "alert" : message ? "status" : undefined}>
                        {error || message || (admin ? zh.adminIntro : zh.intro)}
                    </p>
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
                            tabIndex={admin ? -1 : undefined}
                            maxLength={254}
                            placeholder={admin ? zh.signPrompt : "name@example.com"}
                        />
                    </div>
                    <label htmlFor="password">{zh.password}</label>
                    <div className="control">
                        <input
                            ref={password}
                            id="password"
                            name="password"
                            aria-describedby={error ? "login-help" : undefined}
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
                    <button className="solid" disabled={busy} type="submit">
                        {busy ? zh.signing : zh.login}
                        <ArrowRight />
                    </button>
                </form>
                {!admin && (
                    <a className="setupLink" href="/setup">
                        {setupText.entry}
                    </a>
                )}
            </div>
        </main>
    );
}
