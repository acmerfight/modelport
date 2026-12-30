import { ChevronDown, CircleAlert, KeyRound, LogOut, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Usage, usage } from "../shared/contracts/api.ts";
import { zh } from "../shared/locale/zh.ts";
import { notice, read, request } from "./api.ts";
export function Brand() {
    return (
        <div className="brand" title={zh.brand}>
            <img src="/port.svg" width="34" height="34" alt="" />
            ModelPort
        </div>
    );
}

export function modelLabel(id: string) {
    return id.replace(
        /^gpt-([0-9.]+)-([a-z])([a-z]*)$/,
        (_, version: string, first: string, tail: string) => "GPT-" + version + " " + first.toUpperCase() + tail,
    );
}
function Password({ name, dirty }: { name: string; dirty: boolean }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [error, fail] = useState(""),
        [busy, spin] = useState(false);
    async function submit(form: HTMLFormElement) {
        const data = new FormData(form);
        if (data.get("newPassword") !== data.get("confirm")) {
            fail(zh.mismatch);
            return;
        }
        spin(true);
        try {
            await request(name, "/password", { password: data.get("password"), newPassword: data.get("newPassword") });
            window.dispatchEvent(new Event("password-changed"));
        } catch (e) {
            fail(notice(e));
        } finally {
            spin(false);
        }
    }
    return (
        <>
            <button
                type="button"
                className="icon"
                aria-label={zh.changePassword}
                title={zh.changePassword}
                onClick={() => dialog.current?.showModal()}
            >
                <KeyRound />
            </button>
            <dialog
                ref={dialog}
                className="decision secrets"
                aria-label={zh.changePassword}
                onClose={(e) => {
                    fail("");
                    e.currentTarget.querySelector("form")?.reset();
                }}
            >
                <h2>{zh.changePassword}</h2>
                <p>
                    {zh.changeHint} {dirty ? zh.exitDraft : ""}
                </p>
                <form
                    onInput={() => fail("")}
                    onSubmit={(e) => {
                        e.preventDefault();
                        void submit(e.currentTarget);
                    }}
                >
                    <label>
                        {zh.original}
                        <input type="password" name="password" autoComplete="current-password" required />
                    </label>
                    <label>
                        {zh.choosePassword}
                        <input
                            type="password"
                            name="newPassword"
                            minLength={12}
                            maxLength={128}
                            autoComplete="new-password"
                            placeholder={zh.passRule}
                            required
                        />
                    </label>
                    <label>
                        {zh.confirmPassword}
                        <input type="password" name="confirm" autoComplete="new-password" required />
                    </label>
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
        </>
    );
}
export function Logout({
    name,
    label = name,
    dirty = false,
    beforeExit,
}: {
    name: string;
    label?: string;
    dirty?: boolean;
    beforeExit?: (leave: () => void) => void;
}) {
    const [error, fail] = useState("");
    async function logout() {
        try {
            await request(name, "/logout", {});
            window.dispatchEvent(new Event("signed-out"));
        } catch (e) {
            fail(notice(e));
        }
    }
    return (
        <div className="profile">
            <div className="row">
                <span className="avatar">{label[0]?.toUpperCase()}</span>
                <strong title={label}>{label}</strong>
                {beforeExit && <Password name={name} dirty={dirty} />}
                <button
                    type="button"
                    className="icon"
                    title={zh.signout}
                    aria-label={zh.signout}
                    onClick={() => (beforeExit ? beforeExit(logout) : void logout())}
                >
                    <LogOut />
                </button>
            </div>
            <Warning message={error} />
        </div>
    );
}
export function Warning({ message }: { message: string }) {
    return message ? (
        <div role="alert" className="error">
            <CircleAlert />
            {message}
        </div>
    ) : null;
}
const fmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
export function Balance({ name, path }: { name: string; path: string }) {
    return useBalance(name, path).panel;
}
export function useBalance(name: string, path: string, version = 0) {
    const [info, save] = useState<Usage>(),
        [error, fail] = useState(""),
        [count, bump] = useState(0),
        [busy, spin] = useState(true);
    const refreshId = path + "?refresh=" + version + "-" + count;
    useEffect(() => {
        const controller = new AbortController();
        fail("");
        spin(true);
        void read(name, refreshId, usage, controller.signal)
            .then((v) => {
                if (!controller.signal.aborted) {
                    save(v);
                }
            })
            .catch((e) => {
                if (!controller.signal.aborted) {
                    // 刷新失败不能让已知用尽或过期的套餐恢复发送。
                    save((previous) => (previous?.status === "active" ? undefined : previous));
                    fail(notice(e));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) {
                    spin(false);
                }
            });
        return () => controller.abort();
    }, [name, refreshId]);
    const member = path === "/usage";
    const reload = () => bump((x) => x + 1);
    const inactive = info && info.status !== "active" ? zh[info.status] : "";
    const available = info?.status === "active" && info.reserved_points > 0 ? info.available_points : undefined;
    const label = available === undefined ? zh.balance : zh.available;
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
            {!member && (info.default_model || info.allowed_models?.length || info.default_effort) && (
                <span>
                    {modelLabel(info.default_model ?? info.allowed_models?.[0] ?? zh.unknown)} {info.default_effort}
                </span>
            )}
        </div>
    );
    const panel = (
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
    return { panel, inactive, busy, reload, error };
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
