import { Ban, Ellipsis, KeyRound, Plus, RotateCcwKey, Search, UserCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { zh } from "../../shared/locale/zh.ts";
import type { Admin as AdminModel, AdminViewData, MemberData, Receipt as Result } from "../view-models/admin.ts";
import type { MemberAction } from "../view-models/member-actions.ts";
import type { Profile } from "../view-models/session.ts";
import { Brand, Logout, useConfirmation, Warning } from "./common.tsx";
import { CopyAction } from "./copy.ts";
import { ActionMenu } from "./menu.tsx";

function Receipt({ data, close }: { readonly data: Result; readonly close: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [closing, warn] = useState(false);
    useEffect(() => {
        dialog.current?.showModal();
    }, []);
    const { localAddress, fields } = data;
    return (
        <dialog
            ref={dialog}
            className="decision secrets"
            aria-label={zh.deliver}
            onClose={close}
            onCancel={(event) => {
                if (!closing) {
                    event.preventDefault();
                    warn(true);
                }
            }}
        >
            <h2>{zh.deliver}</h2>
            <p>{zh.receipt}</p>
            {localAddress && <p className="localOnly">{zh.localLogin}</p>}
            {fields.map(
                ([label, v]) =>
                    v && (
                        <div className="deliveryField" key={label}>
                            <label>
                                {label}
                                <input readOnly value={v} autoComplete="off" onFocus={(e) => e.target.select()} />
                            </label>
                            <CopyAction compact label={zh.copyField(label)} read={() => v} />
                        </div>
                    ),
            )}
            {data.verify && <p>{zh.verifyHint}</p>}
            {closing && <Warning message={zh.closeReceipt} />}
            <form method="dialog">
                <button type="submit" value="apply">
                    {zh.finish}
                </button>
            </form>
        </dialog>
    );
}

function KeyActions({
    state,
    busy,
    change,
}: {
    readonly state: NonNullable<MemberData["keys"]>;
    readonly busy: boolean;
    readonly change: (operation: MemberAction) => void;
}) {
    if (state.kind === "failed") {
        return <Warning message={state.message} />;
    }
    if (state.kind === "loading") {
        return <p role="status">{zh.wait}</p>;
    }
    const issued = state.value.api;
    return (
        <div className="actions keyAccess">
            <span className="keyState">{issued ? zh.hasKey : zh.webOnly}</span>
            <button type="button" disabled={busy} onClick={() => change("issueKey")}>
                {issued ? zh.apiNew : zh.apiIssue}
            </button>
            {issued && (
                <button type="button" className="danger" disabled={busy} onClick={() => change("revokeKey")}>
                    {zh.apiOff}
                </button>
            )}
        </div>
    );
}

type MemberProps = {
    readonly user: MemberData;
    readonly busy: boolean;
    readonly details: ReactNode;
    readonly update: (user: MemberData, operation: MemberAction) => void;
    readonly toggleKey: (name: string) => void;
    readonly toggleBalance: (name: string) => void;
    readonly entry: (node: HTMLButtonElement | null) => void;
};
function Member({ user, busy, details, update, toggleBalance, toggleKey, entry }: MemberProps) {
    const { keys } = user;
    const label = user.email;
    return (
        <article className="member">
            <div className="row">
                <div className="identity row">
                    <span className="avatar">{label[0]?.toUpperCase()}</span>
                    <strong>{label}</strong>
                </div>
                <span className={user.active ? "badge" : "inactive"}>{user.status}</span>
                {user.active && (
                    <button
                        type="button"
                        className="memberBalance"
                        disabled={busy}
                        onClick={() => toggleBalance(user.name)}
                        aria-expanded={Boolean(details)}
                    >
                        {zh.choose}
                    </button>
                )}
                <ActionMenu
                    label={zh.memberActions(label)}
                    className="icon"
                    disabled={busy}
                    trigger={entry}
                    items={[
                        ...(user.active
                            ? [
                                  { label: zh.apiKey, icon: <KeyRound />, run: () => toggleKey(user.name) },
                                  {
                                      label: zh.reset,
                                      icon: <RotateCcwKey />,
                                      run: () => update(user, "resetPassword"),
                                  },
                              ]
                            : []),
                        {
                            label: user.accessLabel,
                            icon: user.disabling ? <Ban /> : <UserCheck />,
                            danger: user.disabling,
                            run: () => update(user, "toggleAccess"),
                        },
                    ]}
                >
                    <Ellipsis />
                </ActionMenu>
            </div>
            {user.pending &&
                (user.delayed ? <Warning message={zh.delayedDisable} /> : <p role="status">{user.progress}</p>)}
            {keys && user.active && (
                <KeyActions state={keys} busy={busy} change={(operation) => update(user, operation)} />
            )}
            {details && user.active && details}
        </article>
    );
}

type Props = {
    readonly name: string;
    readonly profile: Profile;
    readonly data: AdminViewData;
    readonly suspended: boolean;
    readonly actions: Omit<AdminModel, "state" | "directory" | "stop">;
    readonly balance: (name: string) => ReactNode;
};
export function Admin({ name, profile, data, suspended, actions, balance }: Props) {
    const { users, total, query, feedback: result, receipt, busy, link, verifiedEmail, listError } = data;
    const error = result?.kind === "error" ? result.message : "";
    const info = result?.kind === "success" ? result.message : "";
    const { verify } = actions;
    const address = useRef<HTMLInputElement>(null);
    const { confirm, dialog } = useConfirmation();
    // 提交时按钮停用，列表也会重新载入，浏览器留不住焦点。结果处理完后回到发起操作的位置。
    const invite = useRef<HTMLButtonElement>(null);
    const entries = useRef(new Map<string, HTMLButtonElement>());
    const origin = useRef<{ readonly member: string | undefined }>(undefined);
    useEffect(() => {
        if (!origin.current || busy || receipt || !users) {
            return;
        }
        const { member } = origin.current;
        origin.current = undefined;
        if (document.activeElement === document.body) {
            const target = member === undefined ? invite.current : entries.current.get(member);
            target?.focus({ preventScroll: true });
        }
    }, [busy, receipt, users]);
    const feedback = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (error || info) {
            feedback.current?.scrollIntoView({ block: "nearest" });
        }
    }, [error, info]);
    return (
        <div className="admin">
            <header className="row">
                <Brand />
                <span className="sectionName">{zh.console}</span>
                <Logout label={name} profile={profile} />
            </header>
            <main>
                <section className="pageTitle">
                    <div className="row">
                        <h1>{zh.users}</h1>
                        {Boolean(total) && (
                            <button
                                type="button"
                                className="addMember"
                                disabled={busy}
                                onClick={() => address.current?.focus()}
                            >
                                <Plus />
                                {zh.openUser}
                            </button>
                        )}
                    </div>
                    <p>{zh.bindTip}</p>
                </section>
                <div ref={feedback}>
                    <Warning message={error} />
                    {info && (
                        <p role="status" className="success">
                            {info}
                        </p>
                    )}
                </div>
                <div className="columns">
                    <form
                        className="card"
                        onSubmit={(e) => {
                            e.preventDefault();
                            const form = e.currentTarget;
                            origin.current = { member: undefined };
                            actions.create(new FormData(form), () => form.reset());
                        }}
                    >
                        <h2>{zh.newUser}</h2>
                        <label>
                            {zh.email}
                            <input
                                ref={address}
                                name="email"
                                type="email"
                                disabled={busy}
                                onChange={() => verify(undefined)}
                                maxLength={254}
                                autoComplete="off"
                                placeholder="name@example.com"
                                required
                            />
                        </label>
                        <label className="tick">
                            <input
                                type="checkbox"
                                checked={link}
                                disabled={busy}
                                onChange={(e) => {
                                    verify(undefined);
                                    actions.link(e.target.checked);
                                }}
                            />
                            {zh.linkExisting}
                        </label>
                        {link ? (
                            <p>{zh.linkDetail}</p>
                        ) : (
                            <>
                                <label>
                                    {zh.monthly}
                                    <input
                                        type="number"
                                        min="1"
                                        max="1000000"
                                        name="points"
                                        disabled={busy}
                                        defaultValue={1000}
                                        required
                                    />
                                </label>
                                <label className="tick">
                                    <input type="checkbox" name="api" disabled={busy} />
                                    {zh.giveKey}
                                </label>
                            </>
                        )}
                        <label className="tick">
                            <input
                                type="checkbox"
                                name="verified"
                                disabled={busy}
                                checked={verifiedEmail !== undefined}
                                onChange={(e) => verify(e.target.checked ? address.current?.value : undefined)}
                                required
                            />
                            {zh.verified}
                        </label>
                        <button className="solid" ref={invite} disabled={busy} type="submit">
                            <Plus />
                            {link ? zh.linkExisting : zh.issue}
                        </button>
                    </form>
                    <section className="card">
                        <h2>
                            {zh.accountList} <span className="count">{total}</span>
                        </h2>
                        {total !== undefined && total > 5 && (
                            <label className="search">
                                <Search aria-hidden="true" />
                                <input
                                    type="search"
                                    maxLength={254}
                                    aria-label={zh.findMember}
                                    placeholder={zh.findMember}
                                    value={query}
                                    onChange={(e) => actions.find(e.target.value)}
                                />
                            </label>
                        )}
                        {listError ? (
                            <>
                                <Warning message={listError} />
                                <button type="button" onClick={() => actions.load()}>
                                    {zh.reloadMembers}
                                </button>
                            </>
                        ) : users ? (
                            users.length === 0 ? (
                                <p role="status">{total ? zh.noMember : zh.empty}</p>
                            ) : (
                                users.map((u) => (
                                    <Member
                                        key={u.name}
                                        user={u}
                                        details={balance(u.name)}
                                        toggleBalance={actions.toggleBalance}
                                        toggleKey={actions.toggleKey}
                                        busy={busy}
                                        entry={(node) => {
                                            if (node) {
                                                entries.current.set(u.name, node);
                                            } else {
                                                entries.current.delete(u.name);
                                            }
                                        }}
                                        update={(user, operation) => {
                                            const decision = actions.update(user, operation);
                                            if (decision) {
                                                confirm({
                                                    ...decision,
                                                    apply: () => {
                                                        origin.current = { member: user.name };
                                                        decision.apply();
                                                    },
                                                });
                                            }
                                        }}
                                    />
                                ))
                            )
                        ) : (
                            zh.wait
                        )}
                    </section>
                </div>
            </main>
            {dialog}
            {receipt && !suspended && <Receipt data={receipt} close={actions.close} />}
        </div>
    );
}
