import type { Models, Send } from "../contracts/wire.ts";
import type { Usage } from "../domain/pricing.ts";
import type { fairScheduler } from "../service/fair-scheduler.ts";
import type { mediaStore } from "../service/media.ts";
import type { openMonthly } from "../service/monthly.ts";
import type { responseState } from "../service/response-state.ts";
import type { tokenRate } from "../service/token-rate.ts";
import type { createMonitor } from "./monitor.ts";

export type Progress = {
    readonly id: string;
    readonly endpoint: string;
    readonly member: number | undefined;
    readonly started: number;
    stage: "parse" | "queue" | "prepare" | "upstream" | "stream";
    upstreamMs?: number;
    httpStatus?: number;
    client: string;
    readonly agent: string;
    readonly transport: string;
    model: string | null;
    firstMs: number | null;
    events: number;
    usage: Usage | null;
    heavy?: boolean;
    queueMs?: number;
    media?: { files: number; frames: number; segments: number };
    omitted?: string[];
    autoCache?: boolean;
    noSessionHint?: boolean;
    effort?: string | undefined;
    affinity?: string;
    session?: string;
    reservedPoints?: number;
    lastByteAt?: number;
    lastProgressAt?: number;
    firstProgressMs?: number;
    firstTextMs?: number;
    maxProgressGapMs?: number;
    lastAt?: number;
    incompleteReason?: string;
    storeWarning?: string;
    error?: string;
    points?: number | undefined;
    billingPending?: boolean;
    resumes?: number;
};
export type Report = Readonly<
    Progress & {
        outcome: string;
        calls: number;
        toolResults: number;
        usageState: string;
        ms: number;
        quotaBlocked?: boolean;
    }
>;
export type GatewayOptions = {
    readonly token: string;
    readonly managementKey?: string | undefined;
    readonly models?: Models;
    readonly port?: number;
    readonly send?: Send;
    readonly report?: (record: Report) => void;
    readonly idleMs?: number;
    readonly progressMs?: number;
    readonly sockets?: boolean;
    readonly scheduling?: (Parameters<typeof fairScheduler>[0] & Parameters<typeof tokenRate>[0]) | undefined;
    readonly expectedAccount?: string | undefined;
    readonly monitor?: Pick<ReturnType<typeof createMonitor>, "attach" | "inFlight"> & {
        readonly report: (r: Report) => void;
        readonly serve?: ReturnType<typeof createMonitor>["serve"];
        readonly rejected?: ReturnType<typeof createMonitor>["rejected"];
        readonly settlement?: ReturnType<typeof createMonitor>["settlement"];
    };
    readonly monthly?: Awaited<ReturnType<typeof openMonthly>> | null | undefined;
};
export type ServerOptions = GatewayOptions & {
    checkAccess: ((id: number, digest: string, signal: AbortSignal) => Promise<boolean>) | undefined;
    models: Models;
    send: Send;
    checkpoint?: {
        readonly save: (value: unknown) => void;
        readonly take: () =>
            | {
                  histories: Parameters<ReturnType<typeof responseState>["restore"]>[0];
                  files: Parameters<ReturnType<typeof mediaStore>["restore"]>[0];
              }
            | undefined;
    } | null;
    authMode?: string;
};
export type Reject = (status: number, code: string, param?: string | null) => void;
