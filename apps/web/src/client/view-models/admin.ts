import type { z } from "zod";
import { createStore } from "zustand/vanilla";
import { delivery, type Edit, enrollment, keyStatus, members } from "../../shared/contracts/api.ts";
import { zh } from "../../shared/locale/zh.ts";
import { hasCode, notice, read, request } from "../services/api.ts";
import { createBalance } from "./balance.ts";

type Person = z.infer<typeof members>[number];
export type Receipt = z.infer<typeof delivery>;
type KeyInfo = { readonly issued: boolean | undefined; readonly error: string };
type Feedback =
    | { readonly kind: "error"; readonly message: string; readonly pending: boolean }
    | { readonly kind: "success"; readonly message: string };
export type AdminState = {
    readonly users: Person[] | undefined;
    readonly listError: string;
    readonly feedback: Feedback | undefined;
    readonly receipt: Receipt | undefined;
    readonly busy: boolean;
    readonly link: boolean;
    readonly verifiedEmail: string | undefined;
    readonly balances: ReadonlyMap<string, ReturnType<typeof createBalance>>;
    readonly keys: ReadonlyMap<string, KeyInfo>;
};
export function createAdmin(name: string) {
    const state = createStore<AdminState>(() => ({
        users: undefined,
        listError: "",
        feedback: undefined,
        receipt: undefined,
        busy: false,
        link: false,
        verifiedEmail: undefined,
        balances: new Map(),
        keys: new Map(),
    }));
    const { getState: get, setState: set } = state;
    const lifetime = new AbortController();
    const queries = new Map<string, AbortController>();
    let current: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function clearDetails() {
        for (const balance of get().balances.values()) {
            balance.stop();
        }
        for (const query of queries.values()) {
            query.abort();
        }
        queries.clear();
    }
    function stop() {
        lifetime.abort();
        clearTimeout(timer);
        current?.abort();
        clearDetails();
    }
    async function load() {
        current?.abort();
        clearTimeout(timer);
        const c = new AbortController();
        current = c;
        set({ listError: "" });
        try {
            const users = await read(name, "/members", members, c.signal);
            if (c.signal.aborted) {
                return;
            }
            const { feedback } = get();
            const resolved = feedback?.kind === "error" && feedback.pending && !users.some((row) => row.pending);
            clearDetails();
            set({ users, feedback: resolved ? undefined : feedback, balances: new Map(), keys: new Map() });
            if (users.some((row) => row.pending && row.retries !== null)) {
                timer = setTimeout(() => void load(), 60000);
            }
        } catch (error) {
            if (!c.signal.aborted) {
                clearDetails();
                set({ users: undefined, listError: notice(error), balances: new Map(), keys: new Map() });
            }
        }
    }
    function toggleBalance(member: string) {
        const balances = new Map(get().balances);
        const current = balances.get(member);
        if (current) {
            current.stop();
            balances.delete(member);
        } else {
            const item = createBalance(name, "/members/" + member + "/usage");
            balances.set(member, item);
            item.reload();
        }
        set({ balances });
    }
    async function toggleKey(member: string) {
        const keys = new Map(get().keys);
        if (keys.delete(member)) {
            queries.get(member)?.abort();
            queries.delete(member);
            set({ keys });
            return;
        }
        const c = new AbortController();
        queries.set(member, c);
        set({ keys: keys.set(member, { issued: undefined, error: "" }) });
        try {
            const result = await read(name, "/members/" + member + "/key", keyStatus, c.signal);
            if (!c.signal.aborted) {
                set({ keys: new Map(get().keys).set(member, { issued: result.api, error: "" }) });
            }
        } catch (e) {
            if (!c.signal.aborted) {
                set({ keys: new Map(get().keys).set(member, { issued: undefined, error: notice(e) }) });
            }
        }
    }
    async function submit(path: string, change: object, email: string, success: string, created?: () => void) {
        if (get().busy) {
            return;
        }
        set({ busy: true, feedback: undefined });
        const { signal } = lifetime;
        try {
            const response = await request(name, path, change, signal);
            const result = response.status === 204 ? undefined : delivery.parse(await response.json());
            if (signal.aborted) {
                return;
            }
            if (result?.key || result?.password) {
                set({ receipt: { ...result, email } });
            }
            set({ feedback: { kind: "success", message: email + " " + success } });
            if (created) {
                set({ verifiedEmail: undefined, link: false });
                created();
            }
            void load();
        } catch (error) {
            if (signal.aborted) {
                return;
            }
            set({ feedback: { kind: "error", message: notice(error), pending: hasCode(error, "access_pending") } });
            if ("active" in change || "api" in change) {
                void load();
            }
        } finally {
            if (!signal.aborted) {
                set({ busy: false });
            }
        }
    }
    function create(data: FormData, done: () => void) {
        const { link, verifiedEmail } = get();
        const input = enrollment.safeParse({
            email: data.get("email"),
            verified: data.has("verified") && data.get("email") === verifiedEmail,
            api: data.has("api"),
            link,
            ...(link ? {} : { points: Number(data.get("points")) }),
        });
        if (!input.success) {
            set({ feedback: { kind: "error", message: zh.invalidInvite, pending: false } });
            return;
        }
        void submit("/members", input.data, input.data.email, zh.handoff, done);
    }
    function update(user: Person, operation: MemberAction) {
        const patch: Edit =
            operation === "toggleAccess"
                ? { active: !user.active && !user.pending }
                : operation === "resetPassword"
                  ? { reset: true }
                  : {
                        api:
                            operation === "revokeKey"
                                ? "revoke"
                                : get().keys.get(user.name)?.issued
                                  ? "rotate"
                                  : "issue",
                    };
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
        return {
            title: action + " · " + email,
            detail: description,
            action,
            destructive: !("active" in patch && patch.active) && !("api" in patch && patch.api === "issue"),
            apply: () => void submit("/members/" + user.name, patch, email, result),
        };
    }
    return {
        state,
        load: () => void load(),
        stop,
        toggleBalance,
        toggleKey,
        create,
        update,
        close: () => set({ receipt: undefined }),
        verify: (verifiedEmail: string | undefined) => set({ verifiedEmail }),
        link: (link: boolean) => set({ link, verifiedEmail: undefined }),
    };
}
export type Admin = ReturnType<typeof createAdmin>;

export type MemberAction = "toggleAccess" | "resetPassword" | "issueKey" | "revokeKey";
export function adminView({ balances, users, keys, ...data }: AdminState) {
    return {
        ...data,
        users: users?.map((user) => ({
            ...user,
            keys: keys.get(user.name),
            accessLabel: user.pending ? zh.retryDisable : user.active ? zh.disable : zh.enable,
            disabling: user.active || user.pending,
            delayed: user.pending && user.retries !== null && user.retries >= 3,
            progress: user.pending ? (user.retries === null ? zh.manualDisable : zh.autoDisable) : "",
        })),
    };
}
export type AdminViewData = ReturnType<typeof adminView>;
export type MemberData = NonNullable<AdminViewData["users"]>[number];
