import type { ToolClient } from "../contracts/tools.ts";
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
    readonly stage: "parse" | "queue" | "prepare" | "upstream" | "stream";
    readonly upstreamMs?: number;
    readonly httpStatus?: number;
    readonly client: string;
    readonly agent: string;
    readonly transport: string;
    readonly model: string | null;
    readonly firstMs: number | null;
    readonly events: number;
    readonly usage: Usage | null;
    readonly heavy?: boolean;
    readonly queueMs?: number;
    readonly media?: { readonly files: number; readonly frames: number; readonly segments: number };
    readonly omitted?: readonly string[];
    readonly autoCache?: boolean;
    readonly noSessionHint?: boolean;
    readonly effort?: string | undefined;
    readonly affinity?: string;
    readonly session?: string;
    readonly reservedPoints?: number;
    readonly lastByteAt?: number;
    readonly lastProgressAt?: number;
    readonly firstProgressMs?: number;
    readonly firstTextMs?: number;
    readonly maxProgressGapMs?: number;
    readonly lastAt?: number;
    readonly incompleteReason?: string;
    readonly storeWarning?: string;
    readonly error?: string;
    readonly points?: number | undefined;
    readonly billingPending?: boolean;
    readonly resumes?: number;
};
export type Report = Readonly<
    Progress & {
        readonly outcome: string;
        readonly calls: number;
        readonly toolResults: number;
        readonly usageState: string;
        readonly ms: number;
        readonly quotaBlocked?: boolean;
    }
>;
export type GatewayOptions = {
    readonly token: string;
    readonly managementKey?: string | undefined;
    readonly models?: Models;
    readonly port?: number;
    readonly publicOrigin?: string | undefined;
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
    readonly toolClient: ToolClient;
    readonly saveImage:
        | ((
              id: number,
              digest: string,
              attempt: string,
              output: readonly unknown[],
              signal: AbortSignal,
          ) => Promise<boolean>)
        | undefined;
    readonly checkAccess: ((id: number, digest: string, signal: AbortSignal) => Promise<boolean>) | undefined;
    readonly models: Models;
    readonly send: Send;
    readonly checkpoint?: {
        readonly save: (value: unknown) => void;
        readonly take: () =>
            | {
                  readonly histories: Parameters<ReturnType<typeof responseState>["restore"]>[0];
                  readonly files: Parameters<ReturnType<typeof mediaStore>["restore"]>[0];
              }
            | undefined;
    } | null;
    readonly authMode?: string;
};
export type Reject = (status: number, code: string, param?: string | null) => void;
