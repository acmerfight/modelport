import type { MemberCommand, MemberGrant } from "@modelport/contracts";
import type {
    Account,
    Attachment,
    Citation,
    EarlierFiles,
    Effort,
    EventData,
    Member,
    Mode,
    ModelDetails,
    Preference,
    Preferences,
    Source,
    Turn,
    Usage,
} from "../../shared/contracts/api.ts";

type Login = {
    readonly name: string;
    readonly version: number;
    readonly password: string;
    readonly email: string | null;
};
export type Actor = Account & { readonly token: string; readonly version: number };
type Secret = { readonly cipher: string; readonly digest: string };
type Attempt = {
    readonly id: string;
    readonly text: string;
    readonly revision: number;
    readonly replace: boolean;
    readonly unique: string;
    readonly requestId: string;
};
export type Result = {
    readonly answer: string;
    readonly sources: readonly Source[];
    readonly references: readonly Source[];
    readonly citations: readonly Citation[];
    readonly jpeg?: string;
};
export type Progress = Extract<EventData, { readonly type: "text" | "status" }>;
export type Store = {
    readonly limit: (scope: string, max: number) => Promise<boolean>;

    readonly login: (email: string) => Promise<Login | null>;
    readonly replacePassword: (user: Login, password: string, actor: Actor) => Promise<boolean>;
    readonly open: (login: Login, token: string, stamp: string, expiresAt: number) => Promise<boolean>;
    readonly auth: (token: string, stamp: string) => Promise<Actor | null>;
    readonly close: (token: string) => Promise<void>;
    readonly members: (actor: Actor) => Promise<readonly Member[]>;
    readonly add: (actor: Actor, name: string, email: string, password: string, secret: Secret) => Promise<boolean>;
    readonly reset: (actor: Actor, name: string, password: string) => Promise<boolean>;
    readonly beginAccess: (
        actor: Actor,
        name: string,
        enable: boolean,
    ) => Promise<{ readonly version: number; readonly cipher: string } | null>;
    readonly finishAccess: (actor: Actor, name: string, version: number, enable: boolean) => Promise<boolean>;
    readonly claimSuspensions: (
        at: number,
    ) => Promise<readonly { readonly name: string; readonly version: number; readonly cipher: string }[]>;
    readonly confirmSuspension: (name: string, version: number) => Promise<void>;
    readonly binding: (actor: Actor, name: string) => Promise<string | null>;
    readonly preferences: (actor: Actor) => Promise<Preferences>;
    readonly prefer: (actor: Actor, change: Preference) => Promise<boolean>;
    readonly threads: (
        actor: Actor,
        keyword?: string,
    ) => Promise<
        readonly {
            readonly id: string;
            readonly title: string;
            readonly updated: number;
            readonly pending?: boolean | undefined;
        }[]
    >;
    readonly turns: (actor: Actor, id: string) => Promise<readonly Turn[]>;
    readonly rename: (actor: Actor, id: string, title: string) => Promise<boolean>;
    // 只有首轮已完整回答且还没有标题的对话才返回内容。
    readonly topic: (
        actor: Actor,
        id: string,
    ) => Promise<{ readonly question: string; readonly file: string | null; readonly answer: string } | null>;
    readonly saveTitle: (
        actor: Actor,
        digest: string,
        entry: {
            readonly chat: string;
            readonly subject: string;
            readonly attempt: string;
            readonly title: string;
        },
    ) => Promise<boolean>;
    readonly remove: (actor: Actor, id: string, revision?: number) => Promise<"deleted" | "changed" | "missing">;
    readonly claim: (actor: Actor, input: Attempt) => Promise<boolean>;
    readonly receipts: (
        at: number,
    ) => Promise<readonly { readonly attempt: string; readonly owner: string; readonly cipher: string }[]>;
    readonly acknowledged: (attempt: string) => Promise<void>;
    readonly deliveries: (
        at: number,
        owner?: string,
    ) => Promise<
        readonly {
            readonly owner: string;
            readonly cipher: string;
            readonly digest: string;
            readonly mode: Mode;
            readonly attempt: string;
        }[]
    >;
    readonly saveResult: (owner: string, digest: string, attempt: string, result: Result) => Promise<boolean>;
    readonly pending: (
        actor: Actor,
        input: Attempt,
        delivery?: { readonly mode: Mode; readonly model: string; readonly files: readonly Attachment[] },
    ) => Promise<boolean>;
    readonly image: (actor: Actor, id: string) => Promise<string | null>;
    readonly release: (input: Attempt) => Promise<void>;
    readonly cancel: (
        actor: Actor,
        attempt: { readonly id: string; readonly revision: number; readonly request_id: string },
        answer: string | undefined,
    ) => Promise<"committed" | "cancelled" | "absent" | { readonly attempt: string }>;
    readonly clean: () => Promise<void>;
};
export type Provider = {
    readonly base: string;
    readonly manage: (command: MemberCommand, signal: AbortSignal) => Promise<MemberGrant>;
    readonly usage: (key: string, signal: AbortSignal) => Promise<Usage>;
    readonly models: (key: string, signal: AbortSignal) => Promise<readonly string[]>;
    readonly capabilities: (key: string, signal: AbortSignal) => Promise<readonly ModelDetails[]>;
    readonly acknowledge: (key: string, attempt: string, signal: AbortSignal) => Promise<void>;
    readonly result: (mode: Mode, key: string, attempt: string, signal: AbortSignal) => Promise<Result | null>;
    readonly cancelDelivery: (key: string, attempt: string, signal: AbortSignal) => Promise<void>;
    readonly title: (
        key: string,
        text: string,
        signal: AbortSignal,
        options: { readonly requestId: string; readonly attempt: string },
    ) => Promise<string>;
    readonly send: (
        key: string,
        model: string,
        files: readonly Attachment[],
        turns: readonly Turn[],
        question: string,
        signal: AbortSignal,
        options: {
            readonly requestId: string;
            readonly attempt: string;
            readonly mode: Mode;
            readonly search: boolean;
            readonly image: boolean;
            readonly effort: Effort | undefined;
            readonly earlier: EarlierFiles;
        },
    ) => Promise<AsyncGenerator<Progress, Result>>;
};
export type Settings = { readonly admin: string; readonly secret: string };
