import { ChevronDown, ChevronsUpDown, CircleAlert, Eye, EyeOff, KeyRound, LogOut, RefreshCw } from "lucide-react";
import { type ComponentProps, Fragment, type RefObject, useEffect, useId, useRef, useState } from "react";

import { zh } from "../../shared/locale/zh.ts";
import type { BalanceView } from "../view-models/balance.ts";
import type { Profile } from "../view-models/session.ts";
import { ActionMenu } from "./menu.tsx";

export function Brand() {
    return (
        <div className="brand" title={zh.brand}>
            <img src="/port.svg" width="34" height="34" alt="" />
            ModelPort
        </div>
    );
}

export function modelLabel(id: string) {
    return id.replace(/^gpt-(\d+(?:\.\d+)*)(?:-([a-z])([a-z]*))?$/, (_, version: string, first = "", tail = "") =>
        first ? `GPT-${version} ${first.toUpperCase()}${tail}` : `GPT-${version}`,
    );
}

export function PasswordField({
    label,
    visible,
    toggle,
    ...input
}: Omit<ComponentProps<"input">, "type"> & {
    readonly label: string;
    readonly visible: boolean;
    readonly toggle: () => void;
}) {
    return (
        <div className="control">
            <input {...input} type={visible ? "text" : "password"} />
            <button
                type="button"
                className="icon"
                aria-label={visible ? zh.hidePass(label) : zh.showPass(label)}
                onClick={toggle}
            >
                {visible ? <EyeOff /> : <Eye />}
            </button>
        </div>
    );
}

const passwordFields = [
    { name: "password", label: zh.original, autoComplete: "current-password" },
    {
        name: "newPassword",
        label: zh.choosePassword,
        rule: zh.passRule,
        autoComplete: "new-password",
        minLength: 12,
        maxLength: 128,
    },
    { name: "confirm", label: zh.confirmPassword, autoComplete: "new-password" },
] as const;
function Password({
    profile,
    dirty,
    dialog,
}: {
    readonly profile: Profile;
    readonly dirty: boolean;
    readonly dialog: RefObject<HTMLDialogElement | null>;
}) {
    const { passwordError: error, submitting: busy, clearPassword } = profile;
    const fieldId = useId();
    // 一次只显示一个，减少旁人看到的机会。
    const [shown, show] = useState("");
    return (
        <dialog
            ref={dialog}
            className="decision secrets"
            aria-label={zh.changePassword}
            onClose={(e) => {
                clearPassword();
                show("");
                e.currentTarget.querySelector("form")?.reset();
            }}
        >
            <h2>{zh.changePassword}</h2>
            <p>
                {zh.changeHint} {dirty ? zh.exitDraft : ""}
            </p>
            <form
                onInput={() => clearPassword()}
                onSubmit={(e) => {
                    e.preventDefault();
                    show("");
                    profile.password(new FormData(e.currentTarget));
                }}
            >
                {passwordFields.map(({ label, name, ...field }) => {
                    const { rule, ...input } = { rule: "", ...field };
                    return (
                        <Fragment key={name}>
                            <label htmlFor={fieldId + name}>
                                {label} {rule && <small>{rule}</small>}
                            </label>
                            <PasswordField
                                {...input}
                                id={fieldId + name}
                                name={name}
                                label={label}
                                visible={shown === name}
                                toggle={() => show(shown === name ? "" : name)}
                                required
                            />
                        </Fragment>
                    );
                })}
                <Warning message={error} />
                <div className="actions">
                    <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>
                        {zh.cancel}
                    </button>
                    <button type="submit" value="apply" disabled={busy}>
                        {zh.save}
                    </button>
                </div>
            </form>
        </dialog>
    );
}

export function Logout({
    profile,
    label,
    dirty = false,
    beforeExit,
}: {
    readonly profile: Profile;
    readonly label: string;
    readonly dirty?: boolean;
    readonly beforeExit?: (leave: () => void) => void;
}) {
    const { logout, logoutError: error } = profile;
    const passwordDialog = useRef<HTMLDialogElement>(null);
    const at = label.lastIndexOf("@");
    const identity = (
        <>
            <span className="avatar" aria-hidden="true">
                {label[0]?.toUpperCase()}
            </span>
            <strong>
                {at > 0 ? (
                    <>
                        {label.slice(0, at)}
                        <wbr />
                        {label.slice(at)}
                    </>
                ) : (
                    label
                )}
            </strong>
        </>
    );
    return (
        <div className="profile">
            {beforeExit ? (
                <>
                    <ActionMenu
                        label={zh.account + " · " + label}
                        className="identity accountMenu"
                        side="top"
                        align="start"
                        disabled={profile.submitting}
                        items={[
                            {
                                label: zh.changePassword,
                                icon: <KeyRound />,
                                run: () => passwordDialog.current?.showModal(),
                            },
                            { label: zh.signout, icon: <LogOut />, run: () => beforeExit(logout) },
                        ]}
                    >
                        {identity}
                        <ChevronsUpDown />
                    </ActionMenu>
                    <Password profile={profile} dirty={dirty} dialog={passwordDialog} />
                </>
            ) : (
                <div className="row">
                    <div className="identity">{identity}</div>
                    <button
                        type="button"
                        className="icon"
                        title={zh.signout}
                        aria-label={zh.signout}
                        disabled={profile.submitting}
                        onClick={() => void logout()}
                    >
                        <LogOut />
                    </button>
                </div>
            )}
            <Warning message={error} />
        </div>
    );
}
export function Warning({ message }: { readonly message: string }) {
    return message ? (
        <div role="alert" className="error">
            <CircleAlert />
            {message}
        </div>
    ) : null;
}
const fmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });

export function Balance({ balance, member = false }: { readonly balance: BalanceView; readonly member?: boolean }) {
    const { info, error, busy, inactive, reload, available, label } = balance;
    const details = info && (
        <div className="breakdown">
            <progress aria-label={label} max={info.included_points || 1} value={available ?? info.remaining_points} />
            <span>
                {zh.used} {fmt.format(info.used_points)} / {fmt.format(info.included_points)} {zh.points}
            </span>
            {info.reserved_points > 0 && (
                <span>
                    {zh.reserved} {fmt.format(info.reserved_points)} {zh.points}
                </span>
            )}
            {info.pending_review ? <span>{zh.review(info.pending_review)}</span> : null}
            <span>
                {new Date(info.expires_at).toLocaleDateString("zh-CN")} {zh.expiry}
            </span>
            {member && <span>{zh.titleCost}</span>}
            {!member && (info.default_model || info.allowed_models?.length || info.default_effort) && (
                <span>
                    {modelLabel(info.default_model ?? info.allowed_models?.[0] ?? zh.unknown)} {info.default_effort}
                </span>
            )}
        </div>
    );
    return (
        <section className="balance">
            <div className="row">
                <details open={!member}>
                    <summary>
                        {label}
                        <strong>
                            {info
                                ? fmt.format(available ?? info.remaining_points) + " " + zh.points
                                : busy
                                  ? zh.wait
                                  : ""}
                        </strong>
                        <ChevronDown />
                    </summary>
                    {details}
                </details>
                <button
                    type="button"
                    className="icon"
                    aria-label={zh.refresh}
                    title={zh.refresh}
                    disabled={busy}
                    onClick={reload}
                >
                    <RefreshCw className={busy ? "spin" : ""} />
                </button>
            </div>
            <Warning message={error} />
            {inactive && !member && <Warning message={inactive + " · " + zh.renew} />}
        </section>
    );
}
type Decision = {
    readonly title: string;
    readonly detail: string;
    readonly action: string;
    readonly destructive?: boolean;
    readonly cancel?: string;
    readonly apply: () => void;
};
export function useConfirmation() {
    const [decision, confirm] = useState<Decision>();
    const box = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        if (decision) {
            box.current?.showModal();
        }
    }, [decision]);
    const dialog = decision && (
        <dialog
            ref={box}
            className="decision"
            aria-labelledby="decision-title"
            aria-describedby="decision-detail"
            onClose={(e) => {
                confirm(undefined);
                if (e.currentTarget.returnValue === "apply") {
                    decision.apply();
                }
            }}
        >
            <h2 id="decision-title">{decision.title}</h2>
            <p id="decision-detail">{decision.detail}</p>
            <form method="dialog">
                <button type="submit" value="cancel">
                    {decision.cancel ?? zh.cancel}
                </button>
                <button type="submit" value="apply" className={decision.destructive ? "destructive" : ""}>
                    {decision.action}
                </button>
            </form>
        </dialog>
    );
    return { confirm, dialog };
}
