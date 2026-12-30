import type { MemberCommand, MemberGrant } from "@modelport/contracts";
import type {
    Account,
    Attachment,
    Effort,
    EventData,
    Mode,
    ModelDetails,
    Preference,
    Preferences,
    Source,
    Turn,
    Usage,
} from "./api.mts";

type Login = {
    readonly name: string;
    readonly version: number;
    readonly password: string;
    readonly email: string | null;
    readonly temporary_until: number | null;
};
export type Actor = Account & { readonly token: string; readonly version: number };
type Secret = { readonly cipher: string; readonly digest: string };
type Reset = { readonly password: string; readonly expires: number };
type Attempt = {
    readonly id: string;
    readonly text: string;
    readonly revision: number;
    readonly unique: string;
    readonly requestId: string;
};
export type Result = { readonly sources: Source[]; readonly jpeg?: string };
export type Progress = Extract<EventData, { type: "text" | "status" }>;
export type Store = {
    limit(scope: string, max: number): Promise<boolean>;
    allowsAccess(name: string, digest: string): Promise<boolean>;
    login(email: string): Promise<Login | null>;
    replacePassword(user: Login, password: string, actor?: Actor): Promise<boolean>;
    open(login: Login, token: string, stamp: string): Promise<boolean>;
    auth(token: string, stamp: string): Promise<Actor | null>;
    close(token: string): Promise<void>;
    members(actor: Actor): Promise<
        {
            name: string;
            email: string | null;
            active: boolean;
            pending: boolean;
            retries: number | null;
            created: number;
        }[]
    >;
    add(actor: Actor, name: string, email: string, password: string, expires: number, secret: Secret): Promise<boolean>;
    reset(actor: Actor, name: string, change: Reset): Promise<boolean>;
    beginAccess(
        actor: Actor,
        name: string,
        enable: boolean,
    ): Promise<{ readonly version: number; readonly cipher: string } | null>;
    finishAccess(actor: Actor, name: string, version: number, enable: boolean): Promise<boolean>;
    claimSuspensions(
        at: number,
    ): Promise<readonly { readonly name: string; readonly version: number; readonly cipher: string }[]>;
    confirmSuspension(name: string, version: number): Promise<void>;
    binding(actor: Actor, name: string): Promise<string | null>;
    preferences(actor: Actor): Promise<Preferences>;
    prefer(actor: Actor, change: Preference): Promise<boolean>;
    threads(actor: Actor, keyword?: string): Promise<{ id: string; title: string; updated: number }[]>;
    turns(actor: Actor, id: string): Promise<Turn[]>;
    remove(actor: Actor, id: string): Promise<boolean>;
    claim(actor: Actor, input: Attempt): Promise<boolean>;
    pending(actor: Actor, input: Attempt): Promise<boolean>;
    image(actor: Actor, id: string): Promise<string | null>;
    commit(
        actor: Actor,
        input: Attempt,
        answer: string,
        model: string,
        files: Attachment[],
        result: Result,
    ): Promise<boolean>;
    release(input: Attempt): Promise<void>;
    cancel(actor: Actor, id: string, revision: number, requestId: string): Promise<void>;
    clean(): Promise<void>;
};
export type Provider = {
    readonly base: string;
    manage(command: MemberCommand, signal: AbortSignal): Promise<MemberGrant>;
    usage(key: string, signal: AbortSignal): Promise<Usage>;
    models(key: string, signal: AbortSignal): Promise<string[]>;
    capabilities(key: string, signal: AbortSignal): Promise<ModelDetails[]>;
    send(
        key: string,
        model: string,
        files: Attachment[],
        turns: Turn[],
        question: string,
        signal: AbortSignal,
        options: { requestId: string; mode: Mode; search: boolean; image: boolean; effort: Effort | undefined },
    ): Promise<AsyncGenerator<Progress, Result>>;
};
export type Settings = { readonly admin: string; readonly secret: string; readonly management?: string | undefined };
