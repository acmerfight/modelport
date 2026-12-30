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
} from "../../shared/contracts/api.ts";

type Login = {
    readonly name: string;
    readonly version: number;
    readonly password: string;
    readonly email: string | null;
    readonly temporary_until: number | null;
};
export type Actor = Account & { readonly token: string; readonly version: number };
type Secret = { readonly cipher: string; readonly digest: string };
type Attempt = {
    readonly id: string;
    readonly text: string;
    readonly revision: number;
    readonly unique: string;
    readonly requestId: string;
};
export type Result = { readonly sources: Source[]; readonly jpeg?: string };
export type Progress = Extract<EventData, { readonly type: "text" | "status" }>;
export type Store = {
    readonly limit: (scope: string, max: number) => Promise<boolean>;
    readonly allowsAccess: (name: string, digest: string) => Promise<boolean>;
    readonly login: (email: string) => Promise<Login | null>;
    readonly replacePassword: (user: Login, password: string, actor?: Actor) => Promise<boolean>;
    readonly open: (login: Login, token: string, stamp: string) => Promise<boolean>;
    readonly auth: (token: string, stamp: string) => Promise<Actor | null>;
    readonly close: (token: string) => Promise<void>;
    readonly members: (actor: Actor) => Promise<
        {
            readonly name: string;
            readonly email: string | null;
            readonly active: boolean;
            readonly pending: boolean;
            readonly retries: number | null;
            readonly created: number;
        }[]
    >;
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
    ) => Promise<{ readonly id: string; readonly title: string; readonly updated: number }[]>;
    readonly turns: (actor: Actor, id: string) => Promise<Turn[]>;
    readonly remove: (actor: Actor, id: string) => Promise<boolean>;
    readonly claim: (actor: Actor, input: Attempt) => Promise<boolean>;
    readonly pending: (actor: Actor, input: Attempt) => Promise<boolean>;
    readonly image: (actor: Actor, id: string) => Promise<string | null>;
    readonly commit: (
        actor: Actor,
        input: Attempt,
        answer: string,
        model: string,
        files: Attachment[],
        result: Result,
    ) => Promise<boolean>;
    readonly release: (input: Attempt) => Promise<void>;
    readonly cancel: (actor: Actor, id: string, revision: number, requestId: string) => Promise<void>;
    readonly clean: () => Promise<void>;
};
export type Provider = {
    readonly base: string;
    readonly manage: (command: MemberCommand, signal: AbortSignal) => Promise<MemberGrant>;
    readonly usage: (key: string, signal: AbortSignal) => Promise<Usage>;
    readonly models: (key: string, signal: AbortSignal) => Promise<string[]>;
    readonly capabilities: (key: string, signal: AbortSignal) => Promise<ModelDetails[]>;
    readonly send: (
        key: string,
        model: string,
        files: Attachment[],
        turns: Turn[],
        question: string,
        signal: AbortSignal,
        options: {
            readonly requestId: string;
            readonly mode: Mode;
            readonly search: boolean;
            readonly image: boolean;
            readonly effort: Effort | undefined;
        },
    ) => Promise<AsyncGenerator<Progress, Result>>;
};
export type Settings = { readonly admin: string; readonly secret: string; readonly management?: string | undefined };
