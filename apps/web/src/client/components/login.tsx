import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { useState } from "react";

import { zh } from "../../shared/locale/zh.ts";
import { Brand, Warning } from "./common.tsx";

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
    return (
        <main className="login">
            <Brand />
            <div className="print" aria-hidden="true" />
            <div className="panel">
                <form
                    onInput={() => clear()}
                    onSubmit={(e) => {
                        e.preventDefault();
                        enter(new FormData(e.currentTarget));
                    }}
                >
                    <h1>{admin ? zh.adminTitle : zh.title}</h1>
                    <p role={message ? "status" : undefined}>{message || (admin ? zh.adminIntro : zh.intro)}</p>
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
                    <Warning message={error} />
                    <button className="solid" disabled={busy} type="submit">
                        {busy ? zh.signing : zh.login}
                        <ArrowRight />
                    </button>
                </form>
            </div>
        </main>
    );
}
