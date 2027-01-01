import type { z } from "zod";
import { createStore } from "zustand/vanilla";
import { delivery, type Edit, enrollment, type Member } from "../../shared/contracts/api.ts";
import { setupText, zh } from "../../shared/locale/zh.ts";
import { hasCode, notice, request, unconfirmed } from "../services/api.ts";
import { createDirectory, type Directory } from "./directory.ts";
import { accessView, confirmation, type MemberAction, memberChange } from "./member-actions.ts";
import { snapshot } from "./state.ts";

function receiptFor(result: z.infer<typeof delivery> | undefined, email: string, origin: string) {
    if (!result) {
        return undefined;
    }
    const password = "password" in result ? result.password : undefined;
    const key = "key" in result ? result.key : undefined;
    if (!password && !key) {
        return undefined;
    }
    const base = "base" in result && key ? result.base : undefined;
    const local = (host: string) =>
        host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127[.]\d+[.]\d+[.]\d+$/.test(host);
    return {
        localAddress: Boolean((password && local(new URL(origin).hostname)) || (base && local(new URL(base).hostname))),
        verify: "api" in result && result.api && !key,
        fields: [
            [zh.email, email],
            [zh.loginAddress, password ? origin + "/" : null],
            [zh.loginPassword, password],
            [setupText.address, base && new URL(base).origin === "https://api.strayhum.com" ? origin + "/setup" : null],
            [zh.apiKey, key],
            [zh.apiBase, base],
        ],
    } as const;
}
export type Receipt = NonNullable<ReturnType<typeof receiptFor>>;
type Submission =
    | { readonly kind: "idle" | "submitting" }
    | { readonly kind: "error"; readonly message: string; readonly pendingMember: string | undefined }
    | { readonly kind: "success"; readonly message: string; readonly receipt: Receipt | undefined };
type Invite = { readonly mode: "open" | "link"; readonly verifiedEmail: string | undefined };
type AdminState = { readonly submission: Submission; readonly invite: Invite; readonly query: string };
const empty: Invite = { mode: "open", verifiedEmail: undefined };

type Command = Edit | z.infer<typeof enrollment>;
function checkResult(change: Command) {
    if ("email" in change) {
        return zh.checkDelivery;
    }
    if ("api" in change) {
        return zh.checkKey;
    }
    return "reset" in change ? zh.checkPassword : zh.checkAccess;
}
function invitation(data: FormData, invite: Invite) {
    const email = data.get("email");
    const link = invite.mode === "link";
    return enrollment.safeParse({
        email,
        verified: data.has("verified") && email === invite.verifiedEmail,
        api: data.has("api"),
        link,
        ...(link ? {} : { points: Number(data.get("points")) }),
    });
}
export function createAdmin(name: string) {
    const state = createStore<AdminState>(() => ({ submission: { kind: "idle" }, invite: empty, query: "" }));
    const { getState: get, setState: set } = state;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const directory = createDirectory(name, (users) => {
        const { submission } = get();
        if (
            submission.kind === "error" &&
            submission.pendingMember &&
            users.some((user) => user.email === submission.pendingMember && user.access === "disabled")
        ) {
            set({ submission: { kind: "idle" } });
        }
    });
    async function submit(
        path: string,
        change: Command,
        email: string,
        success: string,
        created?: () => void,
        member?: string,
    ) {
        if (signal.aborted || get().submission.kind === "submitting") {
            return;
        }
        set({ submission: { kind: "submitting" } });
        try {
            const response = await request(name, path, change, signal);
            const result = response.status === 204 ? undefined : delivery.parse(await response.json());
            if (signal.aborted) {
                return;
            }
            const receipt = receiptFor(result, email, location.origin);
            set({
                submission: { kind: "success", message: email + " " + success, receipt },
                ...(created ? { invite: empty } : {}),
            });
            created?.();
            if (member) {
                directory.refreshMember(member);
            } else {
                directory.load();
            }
        } catch (error) {
            if (signal.aborted) {
                return;
            }
            const uncertain = unconfirmed(error);
            set({
                submission: {
                    kind: "error",
                    message: uncertain ? email + " " + checkResult(change) : notice(error),
                    pendingMember: hasCode(error, "access_pending") ? email : undefined,
                },
            });
            if (uncertain || "active" in change || "api" in change) {
                if (member) {
                    directory.refreshMember(member);
                } else {
                    directory.load();
                }
            }
        }
    }
    function create(data: FormData, done: () => void) {
        if (get().submission.kind === "submitting") {
            return;
        }
        const input = invitation(data, get().invite);
        if (!input.success) {
            set({ submission: { kind: "error", message: zh.invalidInvite, pendingMember: undefined } });
            return;
        }
        void submit("/members", input.data, input.data.email, zh.handoff, done);
    }
    function update(user: Member, operation: MemberAction) {
        const { keys } = directory.state.getState();
        const key = keys.get(user.name);
        const patch = memberChange(user, operation, key?.kind === "ready" ? key.value : undefined);
        if (!patch) {
            return undefined;
        }
        const { result, ...decision } = confirmation(user.email, patch);
        return {
            ...decision,
            apply: () => void submit("/members/" + user.name, patch, user.email, result, undefined, user.name),
        };
    }
    return {
        state: snapshot(state),
        directory: directory.state,
        load: directory.load,
        create,
        update,
        toggleBalance: directory.toggleBalance,
        toggleKey: directory.toggleKey,
        stop() {
            lifetime.abort();
            directory.stop();
        },
        close() {
            const { submission } = get();
            if (submission.kind === "success") {
                set({ submission: { ...submission, receipt: undefined } });
            }
        },
        find: (query: string) => set({ query }),
        verify: (verifiedEmail: string | undefined) => set(({ invite }) => ({ invite: { ...invite, verifiedEmail } })),
        link: (link: boolean) => set({ invite: { mode: link ? "link" : "open", verifiedEmail: undefined } }),
    };
}
export type Admin = ReturnType<typeof createAdmin>;
export function adminView({ submission, invite, query }: AdminState, { list, keys }: Directory) {
    const term = query.trim().toLowerCase();
    return {
        feedback: submission.kind === "error" || submission.kind === "success" ? submission : undefined,
        receipt: submission.kind === "success" ? submission.receipt : undefined,
        busy: submission.kind === "submitting",
        link: invite.mode === "link",
        verifiedEmail: invite.verifiedEmail,
        listError: list.kind === "failed" ? list.message : "",
        query,
        total: list.kind === "ready" ? list.value.length : undefined,
        users:
            list.kind === "ready"
                ? list.value
                      .filter((user) => user.email.includes(term))
                      .map((user) => ({ ...user, ...accessView(user), keys: keys.get(user.name) }))
                : undefined,
    };
}
export type AdminViewData = ReturnType<typeof adminView>;
export type MemberData = NonNullable<AdminViewData["users"]>[number];
