import { createHash, randomBytes } from "node:crypto";
import type { MemberGrant } from "@modelport/contracts";
import { memberError } from "../contracts/member-error.mts";
import { isRecord } from "../contracts/wire.mts";
import { defaultCapacity, defaultPerUser } from "../domain/concurrency.mts";
import { issuePolicy, type KeyOptions, readPolicy } from "../domain/key-policy.mts";
import type { Usage } from "../domain/pricing.mts";
import { imageMicroPoints, meteredModel, microPoints, nextMonth, plan, unit } from "../domain/pricing.mts";
import { quote } from "../domain/reservation.mts";
import { openLedger } from "../storage/ledger.mts";
import { failure } from "../streaming.mts";

type Limits = { readonly points?: number; readonly concurrency?: number };

function checkedAllowance({ points, concurrency }: Limits) {
    if (
        (points !== undefined &&
            (!Number.isSafeInteger(points) || points < 1 || !Number.isSafeInteger(points * unit))) ||
        (concurrency !== undefined &&
            (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > defaultCapacity))
    ) {
        throw memberError("invalid_limits");
    }
    return points === undefined ? undefined : points * unit;
}

function address(raw: unknown) {
    if (typeof raw !== "string") {
        throw memberError("invalid_email");
    }
    const email = raw.trim().toLowerCase();
    const [local, domain, ...tail] = email.split("@");
    if (
        email.length > 254 ||
        !local ||
        local.length > 64 ||
        !/^[a-z0-9_+%'-]+(?:\.[a-z0-9_+%'-]+)*$/.test(local) ||
        !domain ||
        tail.length ||
        !/[.][a-z]{2,63}$/.test(domain) ||
        !domain.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
    ) {
        throw memberError("invalid_email");
    }
    return email;
}
const personalKey = () => "sk-month-" + randomBytes(32).toString("hex");
function verifiedUsage(value: object): Usage {
    if (!("input" in value) || !("cached" in value) || !("output" in value)) {
        throw memberError("invalid_usage");
    }
    const { input, cached, output } = value;
    if (typeof input !== "number" || typeof cached !== "number" || typeof output !== "number") {
        throw memberError("invalid_usage");
    }
    const keys = Object.keys(value);
    if (keys.length === 3) {
        return { input, cached, output };
    }
    if (
        keys.length === 7 &&
        "images" in value &&
        "imageInput" in value &&
        "imageTokens" in value &&
        "imageSource" in value
    ) {
        const { images, imageInput, imageTokens, imageSource } = value;
        if (
            typeof images === "number" &&
            Number.isSafeInteger(images) &&
            images > 0 &&
            typeof imageInput === "number" &&
            typeof imageTokens === "number" &&
            imageTokens > 0 &&
            (imageSource === "included" || imageSource === "reported")
        ) {
            return { input, cached, output, images, imageInput, imageTokens, imageSource };
        }
    }
    throw memberError("invalid_usage");
}

const leaseMs = 120000;
const hash = (k: string) => createHash("sha256").update(k).digest("hex");
// Readers without credential expiry support must reject trial keys.
const personalHash = (key: string, trial = false) => (trial ? "trial:" : "") + hash(key);
const directory = new URL("../../.local/", import.meta.url);
export async function openMonthly(path: URL | string = new URL("monthly.sqlite", directory), now = Date.now) {
    const ledger = await openLedger(path);
    const { transaction, latest } = ledger;
    const retries = new Map<string, NodeJS.Timeout>();
    function member(name: string) {
        const m = name.includes("@") ? ledger.emailOwner(address(name)) : ledger.findMember(name);
        if (!m || m.revoked) {
            throw memberError("unknown_member");
        }
        return m.id;
    }
    function policy(id: number) {
        const stored = ledger.policy(id);
        return stored === undefined ? undefined : readPolicy(stored);
    }
    function resolveKey(header: string | undefined) {
        if (!header || !/^Bearer sk-(?:month|web)-[a-f0-9]{64}$/.test(header ?? "")) {
            return null;
        }
        const identity = ledger.byKey(hash(header.slice(7)), header.startsWith("Bearer sk-web-"), now());
        if (identity === null) {
            return null;
        }
        const access = policy(identity);
        if (access?.expires != null && access.expires <= now()) {
            return null;
        }
        return { identity, policy: access };
    }
    function activate(id: number, limits: Limits, time = now()) {
        const expires = policy(id)?.expires;
        if (expires != null && time >= expires) {
            throw memberError("key_expired");
        }
        const previous = latest(id);
        if (previous && previous.ends > time) {
            throw memberError("period_active");
        }
        const allowance = checkedAllowance(limits) ?? previous?.allowance ?? plan.points * unit;
        if (limits.concurrency !== undefined) {
            ledger.setConcurrency(id, limits.concurrency);
        }
        ledger.startPeriod(id, time, Math.min(nextMonth(time), expires ?? Infinity), plan.price_fen, allowance);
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
    function info(id: number, fallback = defaultPerUser) {
        const p = latest(id);
        if (!p) {
            throw failure("invalid_api_key", 401);
        }
        const access = policy(id);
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
            max_concurrency: ledger.concurrency(id) ?? fallback,
            ...(access?.models && { allowed_models: access.models }),
            ...(access?.defaultModel && { default_model: access.defaultModel }),
            ...(access?.effort && { default_effort: access.effort }),
            ...(access?.expires != null && { key_expires_at: new Date(access.expires).toISOString() }),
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
    function postDebit(
        request: string,
        period: number,
        usage: Usage | null | undefined,
        measured: number,
        state: "settled" | "rejected" | "waived",
    ) {
        const p = ledger.balance(period);
        const charged = Math.min(Math.max(0, p.allowance - p.used - held(period, request)), measured);
        ledger.settle(request, period, usage, measured, charged, state);
        return charged / unit;
    }
    function create(
        name: string,
        email: string,
        limits: Limits & KeyOptions & { readonly trial?: boolean },
        api: boolean,
    ) {
        if (!/^[\p{L}\p{N}_.-]{1,64}$/u.test(name ?? "")) {
            throw memberError("invalid_member_name");
        }
        if (ledger.findMember(name) || ledger.emailOwner(email)) {
            throw memberError("member_exists");
        }
        const key = api ? personalKey() : undefined;
        const time = now();
        const access = issuePolicy(limits, time);
        const id = ledger.insertMember(
            name,
            key ? personalHash(key, limits.trial) : "off-" + randomBytes(24).toString("hex"),
            access !== undefined,
        );
        if (access) {
            ledger.savePolicy(id, JSON.stringify(access));
        }
        ledger.assign(id, email);
        activate(id, limits, time);
        return { id, key };
    }
    const trialEnd = () => now() + 24 * 60 * 60 * 1000;
    function rotate(id: number, trial = false) {
        if (!ledger.hasEmail(id) || !ledger.active(id)) {
            throw memberError("unknown_member");
        }
        const deadline = policy(id)?.expires;
        if (deadline != null && deadline <= now()) {
            throw memberError("key_expired");
        }
        const key = personalKey();
        ledger.expire(id, now());
        ledger.personal(id, personalHash(key, trial));
        if (trial) {
            ledger.expire(id, trialEnd());
        }
        return key;
    }
    function revoke(id: number) {
        ledger.expire(id, now());
        ledger.personal(id, "off-" + id);
    }
    function manage(input: unknown): MemberGrant {
        if (!isRecord(input)) {
            throw memberError("invalid_limits");
        }
        const action = input["action"],
            web = input["web"],
            id = input["id"];
        if (typeof web !== "string" || !/^sk-web-[a-f0-9]{64}$/.test(web)) {
            throw memberError("invalid_limits");
        }
        const webHash = hash(web);
        const result = (memberId: number, key?: string) => ({
            id: memberId,
            api: ledger.hasPersonal(memberId, now()),
            ...(key ? { key } : {}),
        });
        return transaction(() => {
            const linked = ledger.webOwner(webHash);
            if (action === "open" || action === "link") {
                const email = address(input["email"]);
                const current = ledger.emailOwner(email);
                if (linked) {
                    if (current?.id !== linked.id || linked.revoked) {
                        throw memberError("member_exists");
                    }
                    return result(linked.id);
                }
                if (action === "link") {
                    if (!current || current.revoked || ledger.webBinding(current.id)) {
                        throw memberError("unknown_member");
                    }
                    ledger.attach(current.id, webHash);
                    return result(current.id);
                }
                const points = input["points"];
                if (typeof input["api"] !== "boolean" || (points !== undefined && typeof points !== "number")) {
                    throw memberError("invalid_limits");
                }
                const created = create(
                    "user-" + randomBytes(12).toString("hex"),
                    email,
                    points === undefined ? {} : { points },
                    input["api"],
                );
                ledger.attach(created.id, webHash);
                return result(created.id, created.key);
            }
            if (!linked || id !== linked.id || (linked.revoked && action !== "enable" && action !== "disable")) {
                throw memberError("unknown_member");
            }
            if (action === "issue" || action === "rotate") {
                if (action === "issue" && ledger.hasPersonal(id, now())) {
                    throw memberError("member_exists");
                }
                return result(id, rotate(id));
            }
            if (action === "revoke") {
                revoke(id);
            } else if (action === "disable" || action === "enable") {
                const version = input["version"] === undefined ? 0 : input["version"];
                if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
                    throw memberError("invalid_limits");
                }
                if (!ledger.disable(id, action === "disable", version)) {
                    throw memberError("member_exists");
                }
            } else if (action !== "status") {
                throw memberError("invalid_limits");
            }
            return result(id);
        });
    }
    return {
        manage,
        issue(name: string, email: string, limits: Limits & KeyOptions & { readonly trial?: boolean } = {}) {
            return transaction(() => {
                const { id, key } = create(name, address(email), limits, true);
                if (!key) {
                    throw memberError("invalid_limits");
                }
                if (limits.trial) {
                    ledger.expire(id, trialEnd());
                }
                return { key, id };
            });
        },
        rotate(name: string, trial = false) {
            return transaction(() => rotate(member(name), trial));
        },
        renew(name: string, limits: Limits = {}) {
            transaction(() => activate(member(name), limits));
        },
        setLimits(name: string, limits: Limits) {
            const allowance = checkedAllowance(limits);
            if (allowance === undefined && limits.concurrency === undefined) {
                throw memberError("invalid_limits");
            }
            transaction(() => {
                const id = member(name);
                const p = latest(id);
                if (!p || p.ends <= now()) {
                    throw memberError("period_expired");
                }
                if (allowance !== undefined) {
                    if (allowance < p.used + held(p.id)) {
                        throw memberError("allowance_in_use");
                    }
                    ledger.setAllowance(p.id, allowance);
                }
                if (limits.concurrency !== undefined) {
                    ledger.setConcurrency(id, limits.concurrency);
                }
            });
        },
        concurrency: ledger.concurrency,
        exhausted(id: number) {
            const p = latest(id);
            return p !== undefined && p.used >= p.allowance && p.ends > now();
        },
        revoke(name: string) {
            transaction(() => revoke(member(name)));
        },
        webBinding: ledger.webBinding,
        resolveKey,
        authenticate(header: string | undefined) {
            return resolveKey(header)?.identity ?? null;
        },
        info,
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
                const charged = postDebit(request, debit.period, usage, measured, decision);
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
                        points = this.settle(request, usage, rejected);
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
                const allowed = policy(id)?.models;
                if (allowed && !allowed.includes(model)) {
                    throw failure("model_not_allowed", 403);
                }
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
                return postDebit(request, d.period, usage, measured, rejected ? "rejected" : "settled");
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
