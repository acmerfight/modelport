import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { delivery, type Edit, enrollment, keyStatus, members } from "../shared/contracts/api.ts";
import { errors, zh } from "../shared/locale/zh.ts";
import { notice, read, request } from "./api.ts";
import { Balance, Brand, Logout, useConfirmation, Warning } from "./common.tsx";
import { CopyAction } from "./copy.ts";

type Person = z.infer<typeof members>[number];
type Result = z.infer<typeof delivery>;
type Change = Edit;
function Receipt({ data, close }: { data: Result; close: () => void }) {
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
    admin,
    name,
    busy,
    change,
}: {
    admin: string;
    name: string;
    busy: boolean;
    change: (patch: Change) => void;
}) {
    const [issued, setIssued] = useState<boolean>(),
        [error, fail] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        void read(admin, "/members/" + name + "/key", keyStatus, controller.signal)
            .then((state) => {
                if (!controller.signal.aborted) {
                    setIssued(state.api);
                }
            })
            .catch((e) => {
                if (!controller.signal.aborted) {
                    fail(notice(e));
                }
            });
        return () => controller.abort();
    }, [admin, name]);
    if (error) {
        return <Warning message={error} />;
    }
    if (issued === undefined) {
        return <p role="status">{zh.wait}</p>;
    }
    return (
        <div className="actions keyAccess">
            <span className="keyState">{issued ? zh.hasKey : zh.webOnly}</span>
            <button type="button" disabled={busy} onClick={() => change({ api: issued ? "rotate" : "issue" })}>
                {issued ? zh.apiNew : zh.apiIssue}
            </button>
            {issued && (
                <button type="button" className="danger" disabled={busy} onClick={() => change({ api: "revoke" })}>
                    {zh.apiOff}
                </button>
            )}
        </div>
    );
}
function Member({
    user,
    busy,
    admin,
    update,
}: {
    user: Person;
    busy: boolean;
    admin: string;
    update: (u: Person, c: Change) => void;
}) {
    const [details, show] = useState(false),
        [keys, showKeys] = useState(false);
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
                (user.retries !== null && user.retries >= 3 ? (
                    <Warning message={zh.delayedDisable} />
                ) : (
                    <p role="status">{user.retries === null ? zh.manualDisable : zh.autoDisable}</p>
                ))}
            {user.email ? (
                <div className="actions">
                    {user.active && (
                        <>
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => show(!details)}
                                aria-expanded={details}
                            >
                                {zh.choose}
                            </button>
                            <button type="button" disabled={busy} onClick={() => update(user, { reset: true })}>
                                {zh.reset}
                            </button>
                            <button type="button" disabled={busy} aria-expanded={keys} onClick={() => showKeys(!keys)}>
                                {zh.apiKey}
                            </button>
                        </>
                    )}
                    <button
                        type="button"
                        disabled={busy}
                        className={user.active || user.pending ? "danger" : ""}
                        onClick={() => update(user, { active: !user.active && !user.pending })}
                    >
                        {user.pending ? zh.retryDisable : user.active ? zh.disable : zh.enable}
                    </button>
                </div>
            ) : (
                <p>{zh.staged}</p>
            )}
            {keys && user.active && (
                <KeyActions admin={admin} name={user.name} busy={busy} change={(patch) => update(user, patch)} />
            )}
            {details && user.active && <Balance name={admin} path={"/members/" + user.name + "/usage"} />}
        </article>
    );
}
export function Admin({ name, suspended }: { name: string; suspended: boolean }) {
    const [users, save] = useState<Person[]>(),
        [listError, failList] = useState(""),
        [error, fail] = useState(""),
        [info, show] = useState(""),
        [receipt, give] = useState<Result>(),
        [busy, spin] = useState(false),
        [link, attach] = useState(false),
        [verifiedEmail, verify] = useState<string>(),
        [version, refresh] = useState(0);
    const address = useRef<HTMLInputElement>(null);
    const { confirm, dialog } = useConfirmation();
    const feedback = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const c = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        async function load() {
            failList("");
            try {
                const rows = await read(name, "/members?revision=" + version, members, c.signal);
                if (c.signal.aborted) {
                    return;
                }
                save(rows);
                if (!rows.some((row) => row.pending)) {
                    fail((message) => (message === errors["access_pending"] ? "" : message));
                }
                if (rows.some((row) => row.pending && row.retries !== null)) {
                    timer = setTimeout(load, 60000);
                }
            } catch (e) {
                if (!c.signal.aborted) {
                    save(undefined);
                    failList(notice(e));
                }
            }
        }
        void load();
        return () => {
            c.abort();
            clearTimeout(timer);
        };
    }, [name, version]);
    useEffect(() => {
        if (error || info) {
            feedback.current?.scrollIntoView({ block: "nearest" });
        }
    }, [error, info]);
    async function submit(path: string, change: object, email: string, success: string, form?: HTMLFormElement) {
        spin(true);
        fail("");
        show("");
        try {
            const r = await request(name, path, change);
            if (r.status !== 204) {
                const data = delivery.parse(await r.json());
                if (data.key || data.password) {
                    give({ ...data, email });
                }
            }
            show(email + " " + success);
            if (form) {
                form.reset();
                verify(undefined);
                attach(false);
            }
            refresh((n) => n + 1);
        } catch (e) {
            fail(notice(e));
            if ("active" in change || "api" in change) {
                refresh((n) => n + 1);
            }
        } finally {
            spin(false);
        }
    }
    function update(user: Person, patch: Change) {
        const email = user.email;
        if (!email) {
            return;
        }
        const [action, description, result] =
            "active" in patch
                ? patch.active
                    ? [zh.enable, zh.confirmEnable, zh.accountEnabled]
                    : [zh.disable, zh.confirmDisable, zh.accountDisabled]
                : "reset" in patch
                  ? [zh.reset, zh.confirmChange, zh.passwordUpdated]
                  : patch.api === "issue"
                    ? [zh.apiIssue, zh.apiIssueHint, zh.keyIssued]
                    : patch.api === "rotate"
                      ? [zh.apiNew, zh.apiNewHint, zh.keyUpdated]
                      : [zh.apiOff, zh.apiRevokeHint, zh.revoked];
        confirm({
            title: action + " · " + email,
            detail: description,
            action,
            destructive: !("active" in patch && patch.active) && !("api" in patch && patch.api === "issue"),
            apply: () => void submit("/members/" + user.name, patch, email, result),
        });
    }
    function create(form: HTMLFormElement) {
        const data = new FormData(form);
        const input = enrollment.safeParse({
            email: data.get("email"),
            verified: data.has("verified") && data.get("email") === verifiedEmail,
            api: data.has("api"),
            link,
            ...(link ? {} : { points: Number(data.get("points")) }),
        });
        if (!input.success) {
            show("");
            fail(zh.invalidInvite);
            return;
        }
        void submit("/members", input.data, input.data.email, zh.handoff, form);
    }
    return (
        <div className="admin">
            <header className="row">
                <Brand />
                <span className="sectionName">{zh.console}</span>
                <Logout name={name} />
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
                            create(e.currentTarget);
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
                                    attach(e.target.checked);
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
                                <button type="button" onClick={() => refresh((n) => n + 1)}>
                                    {zh.reloadMembers}
                                </button>
                            </>
                        ) : users ? (
                            users.length === 0 ? (
                                <p>{zh.empty}</p>
                            ) : (
                                users.map((u) => (
                                    <Member
                                        key={u.name + ":" + version}
                                        user={u}
                                        admin={name}
                                        busy={busy}
                                        update={update}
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
            {receipt && !suspended && <Receipt data={receipt} close={() => give(undefined)} />}
        </div>
    );
}
