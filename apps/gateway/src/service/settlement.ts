import { memberError } from "../contracts/member-error.ts";
import { verifiedUsage } from "../domain/membership.ts";
import type { Usage } from "../domain/pricing.ts";
import { microPoints, unit } from "../domain/pricing.ts";
import { funds } from "../domain/reservation.ts";
import type { openLedger } from "../storage/ledger.ts";

export function settlement(
    ledger: Awaited<ReturnType<typeof openLedger>>,
    now: () => number,
    held: (period: number, except: string) => number,
) {
    const { transaction } = ledger;
    const retries = new Map<string, NodeJS.Timeout>();
    function postDebit(request: string, period: number, measured: number, state: "settled" | "rejected" | "waived") {
        const p = ledger.balance(period);
        const charged = Math.min(funds(p, held(period, request)).available, measured);
        ledger.settle(request, period, charged, state);
        return charged / unit;
    }

    function settle(request: string, usage: Usage | null | undefined, rejected = false) {
        return transaction(() => {
            const d = ledger.debit(request);
            if (d?.state !== "pending") {
                return;
            }
            const delivery = ledger.awaitingDelivery(request);
            if (delivery === "ready") {
                return;
            }
            if (delivery === "running") {
                ledger.waiveDelivery(request);
                return 0;
            }
            const measured = rejected ? 0 : microPoints(d.model, usage);
            if (measured === null) {
                ledger.release(request);
                return;
            }
            ledger.meter(request, usage, measured);
            return postDebit(request, d.period, measured, rejected ? "rejected" : "settled");
        });
    }
    return {
        settle,
        stageDelivery(request: string, payload: string, usage: Usage | null | undefined, lifetime: number) {
            return transaction(() => {
                const debit = ledger.debit(request);
                const at = now();
                if (debit?.state !== "pending" || !ledger.stage(request, payload, at, at + lifetime)) {
                    return false;
                }
                const measured = microPoints(debit.model, usage);
                ledger.meter(request, measured === null ? null : usage, measured);
                return true;
            });
        },
        acknowledge(member: number, attempt: string) {
            return transaction(() => {
                const delivery = ledger.delivery(member, attempt);
                if (!delivery) {
                    return "missing";
                }
                if (delivery.confirmed) {
                    return "confirmed";
                }
                const at = now();
                if (!delivery.pending || delivery.until <= at) {
                    return "expired";
                }
                if (!delivery.payload) {
                    return "running";
                }
                const { request, period, measured } = delivery;
                ledger.confirmDelivery(request, at);
                if (measured === null) {
                    ledger.release(request);
                } else {
                    postDebit(request, period, measured, "settled");
                }
                return "confirmed";
            });
        },
        cancelDelivery(member: number, attempt: string) {
            return transaction(() => {
                const item = ledger.delivery(member, attempt);
                if (item?.confirmed) {
                    return false;
                }
                if (item?.pending) {
                    ledger.waiveDelivery(item.request);
                }
                return true;
            });
        },
        reviewCount: () => ledger.reviewCount(now()),
        listPending(name?: string) {
            return ledger.pending(name, now());
        },
        reconcile(name: string, request: string, resolution: "waive" | object) {
            return transaction(() => {
                const at = now();
                const debit = ledger.reviewable(name, request, at);
                if (!debit) {
                    throw memberError("not_reviewable");
                }
                const decision = resolution === "waive" ? "waived" : "settled";
                const usage = resolution === "waive" ? null : verifiedUsage(resolution);
                const measured = decision === "waived" ? 0 : microPoints(debit.model, usage);
                if (measured === null) {
                    throw memberError("invalid_usage");
                }
                ledger.meter(request, usage, measured);
                const charged = postDebit(request, debit.period, measured, decision);
                ledger.recordReview(request, decision, at);
                return {
                    request,
                    period: debit.period,
                    decision,
                    measured_points: measured / unit,
                    charged_points: charged,
                };
            });
        },
        retrySettlement(
            request: string,
            usage: Usage | null | undefined,
            rejected: boolean,
            notify?: (id: string, points: number | undefined) => void,
        ) {
            if (retries.has(request) || retries.size >= 128) {
                return;
            }
            const attempt = (n: number) => {
                const timer = setTimeout(() => {
                    retries.delete(request);
                    let points: number | undefined;
                    try {
                        points = settle(request, usage, rejected);
                    } catch {
                        if (n < 2) {
                            attempt(n + 1);
                            return;
                        }
                    }
                    notify?.(request, points);
                }, [250, 1500, 5000][n]);
                timer.unref();
                retries.set(request, timer);
            };
            attempt(0);
        },
        stopRetries() {
            for (const timer of retries.values()) {
                clearTimeout(timer);
            }
            retries.clear();
        },
    };
}
