import { createHash, randomBytes } from "node:crypto";
import { memberError } from "../contracts/member-error.mts";
import type { Usage } from "../domain/pricing.mts";
import { imageMicroPoints, meteredModel, microPoints, nextMonth, plan, unit } from "../domain/pricing.mts";
import { quote } from "../domain/reservation.mts";
import { openLedger } from "../storage/ledger.mts";
import { failure } from "../streaming.mts";

const leaseMs = 120000;
const hash = (k: string) => createHash("sha256").update(k).digest("hex");
const directory = new URL("../../.local/", import.meta.url);
export async function openMonthly(path: URL | string = new URL("monthly.sqlite", directory), now = Date.now) {
    const ledger = await openLedger(path);
    const { transaction, latest } = ledger;
    const retries = new Map<string, NodeJS.Timeout>();
    function member(name: string) {
        const m = ledger.findMember(name);
        if (!m || m.revoked) {
            throw memberError("unknown_member");
        }
        return m.id;
    }
    function activate(id: number) {
        const time = now();
        if ((latest(id)?.ends ?? -Infinity) > time) {
            throw memberError("period_active");
        }
        ledger.startPeriod(id, time, nextMonth(time), plan.price_fen, plan.points * unit);
    }
    function checkActive(id: number) {
        if (!ledger.active(id)) {
            throw failure("invalid_api_key", 401);
        }
        const p = latest(id);
        if (!p || p.ends <= now()) {
            throw failure("subscription_expired", 403);
        }
        if (p.used >= p.allowance) {
            throw Object.assign(failure("insufficient_quota", 402), { until: p.ends });
        }
        return p;
    }
    const held = (period: number, except = "") => ledger.held(period, now(), except);
    function info(id: number) {
        const p = latest(id);
        if (!p) {
            throw failure("invalid_api_key", 401);
        }
        const reserved = held(p.id);
        const { image_generation: images, ...totals } = ledger.totals(p.id, now());
        return {
            reserved_points: reserved / unit,
            available_points: Math.max(0, p.allowance - p.used - reserved) / unit,
            plan: "monthly",
            currency: "CNY",
            price_fen: p.price_fen,
            status: p.ends <= now() ? "expired" : p.used >= p.allowance ? "exhausted" : "active",
            starts_at: new Date(p.starts).toISOString(),
            expires_at: new Date(p.ends).toISOString(),
            included_points: p.allowance / unit,
            used_points: p.used / unit,
            remaining_points: (p.allowance - p.used) / unit,
            ...totals,
            image_generation: {
                ...images,
                measured_points: imageMicroPoints(images.tokens, images.input_tokens) / unit,
            },
        };
    }
    return {
        issue(name: string) {
            if (!/^[\p{L}\p{N}_.-]{1,64}$/u.test(name ?? "")) {
                throw memberError("invalid_member_name");
            }
            return transaction(() => {
                if (ledger.findMember(name)) {
                    throw memberError("member_exists");
                }
                const key = "sk-month-" + randomBytes(32).toString("hex");
                const id = ledger.insertMember(name, hash(key));
                activate(id);
                return { key, id };
            });
        },
        renew(name: string) {
            transaction(() => activate(member(name)));
        },
        revoke(name: string) {
            ledger.revoke(member(name));
        },
        authenticate(header: string | undefined) {
            if (!header || !/^Bearer sk-month-[a-f0-9]{64}$/.test(header ?? "")) {
                return null;
            }
            return ledger.byKey(hash(header.slice(7)));
        },
        info,
        listPending(name: string) {
            return ledger.pending(name, now());
        },
        retrySettlement(request: string, usage: Usage | null | undefined, rejected: boolean) {
            if (retries.has(request) || retries.size >= 128) {
                return;
            }
            const attempt = (n: number) => {
                const timer = setTimeout(() => {
                    retries.delete(request);
                    try {
                        this.settle(request, usage, rejected);
                    } catch {
                        if (n < 2) {
                            attempt(n + 1);
                        } else {
                            console.error("Settlement requires review", request);
                        }
                    }
                }, [250, 1500, 5000][n]);
                timer.unref();
                retries.set(request, timer);
            };
            attempt(0);
        },
        checkActive,
        status(name: string) {
            return info(member(name));
        },
        begin(
            id: number,
            request: string,
            model: string,
            {
                image = false,
                idempotencyKey,
                budget,
                reserve = 10000,
            }: {
                image?: boolean;
                idempotencyKey?: string | undefined;
                budget?: Parameters<typeof quote>[2];
                reserve?: number;
            } = {},
        ) {
            if (!meteredModel(model)) {
                throw failure("model_not_in_plan", 400);
            }
            return transaction(() => {
                const p = checkActive(id);
                // Keep the existing per-period unique index for older image keys too.
                const imageKey = idempotencyKey ? hash(idempotencyKey) : null;
                if (imageKey && ledger.duplicate(p.id, imageKey)) {
                    throw failure(image ? "duplicate_image_request" : "duplicate_request", 409);
                }

                const result = quote(p.allowance - p.used, held(p.id), budget, reserve);
                if (result.kind === "denied") {
                    throw failure(result.code, result.status);
                }
                const at = now();
                ledger.reserve(request, p.id, model, at, imageKey, result.reserve, at + leaseMs);
                return { limit: result.limit, reserve: result.reserve };
            });
        },
        refresh(request: string) {
            return ledger.refresh(request, now() + leaseMs, now());
        },
        settle(request: string, usage: Usage | null | undefined, rejected = false) {
            return transaction(() => {
                const d = ledger.debit(request);
                if (d?.state !== "pending") {
                    return;
                }
                const measured = rejected ? 0 : microPoints(d.model, usage);
                if (measured === null) {
                    ledger.release(request);
                    return;
                }
                const p = ledger.balance(d.period);
                const charged = Math.min(Math.max(0, p.allowance - p.used - held(d.period, request)), measured);
                ledger.settle(request, d.period, usage, measured, charged, rejected ? "rejected" : "settled");
                return charged / unit;
            });
        },
        close() {
            for (const timer of retries.values()) {
                clearTimeout(timer);
            }
            retries.clear();
            ledger.close();
        },
    };
}
