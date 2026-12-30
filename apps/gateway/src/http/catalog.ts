import type http from "node:http";
import type { Model } from "../contracts/wire.ts";
import type { readPolicy } from "../domain/key-policy.ts";
import { meteredModel } from "../domain/pricing.ts";
import type { fairScheduler } from "../service/fair-scheduler.ts";
import type { providerHealth } from "../service/health.ts";
import type { tokenRate } from "../service/token-rate.ts";
import { capabilities } from "./capabilities.ts";
import { reply } from "./reply.ts";
import type { Reject, ServerOptions } from "./types.ts";

export function allowedModel(id: string, policy: ReturnType<typeof readPolicy> | undefined) {
    return meteredModel(id) && (!policy?.models || policy.models.includes(id));
}

const modelInfo = (m: Model) => ({ id: m.id, object: "model", created: m.created ?? 0, owned_by: "local" });
type Catalog = Pick<ServerOptions, "monthly" | "models" | "scheduling"> & {
    readonly catalog: ReadonlyMap<string, Model>;
    readonly authMode: string;
    readonly health: ReturnType<typeof providerHealth>;
    readonly schedulingQueue: ReturnType<typeof fairScheduler>;
    readonly rate: ReturnType<typeof tokenRate> | null;
};
export function catalogRoutes({
    monthly,
    models,
    catalog,
    scheduling,
    authMode,
    health,
    schedulingQueue,
    rate,
}: Catalog) {
    return function handle(
        res: http.ServerResponse,
        reject: Reject,
        route: string,
        detail: RegExpExecArray | null,
        identity: number | string,
        policy: ReturnType<typeof readPolicy> | undefined,
        active: number,
        authRetryAt: number,
    ) {
        const member = typeof identity === "number" && monthly != null;
        const visible = (id: string) => !member || allowedModel(id, policy);
        if (route === "/v1/capabilities") {
            return reply(res, 200, {
                object: "list",
                data: models
                    .filter((m) => visible(m.id))
                    .map((m) => capabilities(policy?.effort ? { ...m, effort: policy.effort } : m)),
            });
        }
        if (route === "/v1/usage") {
            if (!member) {
                return reply(res, 200, { plan: "local_owner" });
            }
            try {
                return reply(res, 200, monthly.info(identity, scheduling?.perUser));
            } catch {
                return reject(503, "ledger_unavailable");
            }
        }
        if (detail) {
            if (!visible(detail[1] ?? "")) {
                return reject(404, "unknown_model", "model");
            }
            const spec = catalog.get(detail[1] ?? "");
            return spec ? reply(res, 200, modelInfo(spec)) : reject(404, "unknown_model", "model");
        }
        if (member && route === "/v1/status") {
            return reject(403, "owner_only");
        }
        if (route === "/v1/status") {
            let pendingReview: number | undefined;
            try {
                pendingReview = monthly?.reviewCount();
            } catch {
                return reject(503, "ledger_unavailable");
            }
            return reply(res, 200, {
                service: "local-responses-v2",
                auth_mode: authMode,
                pid: process.pid,
                health: Object.fromEntries(models.map((m) => [m.id, health.status(m.id)])),
                active,
                scheduling: schedulingQueue.status(),
                pending_review: pendingReview,
                tokenRate: rate?.status(),
                unpriced_models: models.filter((m) => !meteredModel(m.id)).map((m) => m.id),
                login_retry_ms: Math.max(0, authRetryAt - Date.now()),
                models: models.map((m) => m.id),
            });
        }
        {
            const available = models.filter((m) => visible(m.id));
            const entries =
                models.catalog?.filter((m) => visible(m.slug)) ??
                available.map((m) => ({
                    slug: m.id,
                    display_name: m.name || m.id,
                    visibility: "list",
                    context_window: m.contextWindow,
                }));
            return reply(res, 200, {
                object: "list",
                models: entries.map((entry) => ({
                    ...entry,
                    ...(policy?.effort && { default_reasoning_level: policy.effort }),
                    ...(member && { use_responses_lite: false }),
                })),
                data: available.map(modelInfo),
            });
        }
    };
}
