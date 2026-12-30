import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { zh } from "../../shared/locale/zh.ts";
import type {
    Admin as AdminModel,
    AdminViewData,
    MemberAction,
    MemberData,
    Receipt as Result,
} from "../view-models/admin.ts";
import type { Profile } from "../view-models/session.ts";
import { Brand, Logout, useConfirmation, Warning } from "./common.tsx";
import { CopyAction } from "./copy.ts";

function Receipt({ data, close }: { readonly data: Result; readonly close: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [closing, warn] = useState(false);
    useEffect(() => {
        dialog.current?.showModal();
    }, []);
    const local = (host: string) =>
        host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || host.startsWith("127.");
    const localAddress =
        (data.password && local(location.hostname)) || (data.key && data.base && local(new URL(data.base).hostname));
    const fields = [
        [zh.email, data.email],
        [zh.loginAddress, data.password ? location.origin + "/" : null],
        [zh.loginPassword, data.password],
        [zh.apiBase, data.key ? data.base : null],
        [zh.apiKey, data.key],
    ] as const;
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
            {data.api && !data.key && <p>{zh.verifyHint}</p>}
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
    const { issued, error } = state;
    if (error) {
        return <Warning message={error} />;
    }
    if (issued === undefined) {
        return <p role="status">{zh.wait}</p>;
    }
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
};
function Member({ user, busy, details, update, toggleBalance, toggleKey }: MemberProps) {
    const { keys } = user;
    const label = user.email ?? user.name;
    return (
        <article className="member">
            <div className="row">
                <div className="identity row">
                    <span className="avatar">{label[0]?.toUpperCase()}</span>
                    <strong>{label}</strong>
                </div>
                <span className={user.active ? "badge" : "inactive"}>
                    {user.pending ? zh.pendingAccess : user.active ? zh.enabled : zh.disabled}
                </span>
            </div>
            {user.pending &&
                (user.delayed ? <Warning message={zh.delayedDisable} /> : <p role="status">{user.progress}</p>)}
            {user.email ? (
                <div className="actions">
                    {user.active && (
                        <>
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => toggleBalance(user.name)}
                                aria-expanded={Boolean(details)}
                            >
                                {zh.choose}
                            </button>
                            <button type="button" disabled={busy} onClick={() => update(user, "resetPassword")}>
                                {zh.reset}
                            </button>
                            <button
                                type="button"
                                disabled={busy}
                                aria-expanded={Boolean(keys)}
                                onClick={() => toggleKey(user.name)}
                            >
                                {zh.apiKey}
                            </button>
                        </>
                    )}
                    <button
                        type="button"
                        disabled={busy}
                        className={user.disabling ? "danger" : ""}
                        onClick={() => update(user, "toggleAccess")}
                    >
                        {user.accessLabel}
                    </button>
                </div>
            ) : (
                <p>{zh.staged}</p>
            )}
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
    readonly actions: Omit<AdminModel, "state" | "stop">;
    readonly balance: (name: string) => ReactNode;
};
export function Admin({ name, profile, data, suspended, actions, balance }: Props) {
    const { users, feedback: result, receipt, busy, link, verifiedEmail, listError } = data;
    const error = result?.kind === "error" ? result.message : "";
    const info = result?.kind === "success" ? result.message : "";
    const { verify } = actions;
    const address = useRef<HTMLInputElement>(null);
    const { confirm, dialog } = useConfirmation();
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
                    <h1>{zh.users}</h1>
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
                        <button className="solid" disabled={busy} type="submit">
                            <Plus />
                            {link ? zh.linkExisting : zh.issue}
                        </button>
                    </form>
                    <section className="card">
                        <h2>
                            {zh.accountList} <span className="count">{users?.length}</span>
                        </h2>
                        {listError ? (
                            <>
                                <Warning message={listError} />
                                <button type="button" onClick={() => actions.load()}>
                                    {zh.reloadMembers}
                                </button>
                            </>
                        ) : users ? (
                            users.length === 0 ? (
                                <p>{zh.empty}</p>
                            ) : (
                                users.map((u) => (
                                    <Member
                                        key={u.name}
                                        user={u}
                                        details={balance(u.name)}
                                        toggleBalance={actions.toggleBalance}
                                        toggleKey={actions.toggleKey}
                                        busy={busy}
                                        update={(user, operation) => {
                                            const decision = actions.update(user, operation);
                                            if (decision) {
                                                confirm(decision);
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
