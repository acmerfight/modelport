import { createHash, randomBytes } from "node:crypto";
import type { MemberGrant } from "@modelport/contracts";
import { deliveryLifetimeMs, deliveryResponseLimit } from "@modelport/contracts";
import { memberError } from "../contracts/member-error.ts";
import { isRecord } from "../contracts/wire.ts";
import { defaultPerUser } from "../domain/concurrency.ts";
import { issuePolicy, type KeyOptions, readPolicy } from "../domain/key-policy.ts";
import { address, checkedAllowance, type Limits } from "../domain/membership.ts";
import { imageMicroPoints, meteredModel, nextMonth, plan, type Usage, unit } from "../domain/pricing.ts";
import { funds, planStatus, quote } from "../domain/reservation.ts";
import { failure } from "../domain/streaming.ts";
import { openLedger } from "../storage/ledger.ts";
import { settlement } from "./settlement.ts";

const personalKey = () => "sk-month-" + randomBytes(32).toString("hex");
const leaseMs = 120000;
const hash = (k: string) => createHash("sha256").update(k).digest("hex");
// Readers without credential expiry support must reject trial keys.
const personalHash = (key: string, trial = false) => (trial ? "trial:" : "") + hash(key);
const directory = new URL("../../.local/", import.meta.url);
export async function openMonthly(path: URL | string = new URL("monthly.sqlite", directory), now = Date.now) {
    const ledger = await openLedger(path);
    const { transaction, latest } = ledger;
    ledger.expireDeliveries(now());
    const cleanup = setInterval(() => {
        try {
            ledger.expireDeliveries(now());
        } catch {
            console.warn("delivery_cleanup_failed");
        }
    }, 60_000);
    cleanup.unref();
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
        return resolveDigest(hash(header.slice(7)), header.startsWith("Bearer sk-web-"));
    }
    function resolveDigest(digest: string, web: boolean) {
        const identity = ledger.byKey(digest, web, now());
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
        const status = p && planStatus(p, now());
        if (!p || status === "expired") {
            throw failure("subscription_expired", 403);
        }
        if (status === "exhausted") {
            throw Object.assign(failure("insufficient_quota", 402), { until: p.ends });
        }
        return p;
    }
    const held = (period: number, except = "") => ledger.held(period, now(), except);
    const { stopRetries, stageDelivery, ...billing } = settlement(ledger, now, held);
    function info(id: number, fallback = defaultPerUser) {
        const p = latest(id);
        if (!p) {
            throw failure("invalid_api_key", 401);
        }
        const access = policy(id);
        const reserved = held(p.id);
        const { remaining, available } = funds(p, reserved);
        const { image_generation: images, ...totals } = ledger.totals(p.id, now());
        return {
            reserved_points: reserved / unit,
            available_points: available / unit,
            plan: "monthly",
            currency: "CNY",
            price_fen: p.price_fen,
            status: planStatus(p, now()),
            starts_at: new Date(p.starts).toISOString(),
            expires_at: new Date(p.ends).toISOString(),
            max_concurrency: ledger.concurrency(id) ?? fallback,
            ...(access?.models && { allowed_models: access.models }),
            ...(access?.defaultModel && { default_model: access.defaultModel }),
            ...(access?.effort && { default_effort: access.effort }),
            ...(access?.expires != null && { key_expires_at: new Date(access.expires).toISOString() }),
            included_points: p.allowance / unit,
            used_points: p.used / unit,
            remaining_points: remaining / unit,
            ...totals,
            image_generation: {
                ...images,
                measured_points: imageMicroPoints(images.tokens, images.input_tokens) / unit,
            },
        };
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
                    if (!current || current.revoked || ledger.hasBinding(current.id)) {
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
            if (action === "status") {
                return input["versioned"] === true ? { ...result(id), keyVersion: ledger.keyVersion(id) } : result(id);
            }
            if (action === "issue" || action === "rotate" || action === "revoke") {
                const expected = input["keyVersion"];
                if (expected !== undefined && expected !== ledger.keyVersion(id)) {
                    throw memberError("member_exists");
                }
                if (action === "revoke") {
                    revoke(id);
                    return result(id);
                }
                if (ledger.hasPersonal(id, now()) !== (action === "rotate")) {
                    throw memberError("member_exists");
                }
                return result(id, rotate(id));
            }
            if (action === "disable" || action === "enable") {
                const version = input["version"];
                if (typeof version !== "number" || !Number.isSafeInteger(version) || version <= 0) {
                    throw memberError("invalid_limits");
                }
                if (!ledger.disable(id, action === "disable", version)) {
                    throw memberError("member_exists");
                }
            } else {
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
                if (!p || planStatus(p, now()) === "expired") {
                    throw memberError("period_expired");
                }
                if (allowance !== undefined) {
                    if (allowance < funds(p, held(p.id)).committed) {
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
            return p !== undefined && planStatus(p, now()) === "exhausted";
        },
        revoke(name: string) {
            transaction(() => revoke(member(name)));
        },
        saveResult(request: string, output: readonly unknown[], usage: Usage | null | undefined) {
            const payload = JSON.stringify({ status: "completed", output });
            return (
                Buffer.byteLength(payload) <= deliveryResponseLimit &&
                stageDelivery(request, payload, usage, deliveryLifetimeMs)
            );
        },
        result(member: number, attempt: string) {
            const item = ledger.delivery(member, attempt);
            return item?.pending && item.until > now() ? item.payload : undefined;
        },
        resolveKey,
        imageGrant(key: string) {
            // The short-lived download grant retains only the digest. A key
            // rotation or revocation invalidates already issued links.
            const digest = hash(key);
            return () => {
                const member = resolveDigest(digest, false);
                if (!member) {
                    return false;
                }
                const period = latest(member.identity);
                return !!period && period.ends > now();
            };
        },
        authenticate(header: string | undefined) {
            return resolveKey(header)?.identity ?? null;
        },
        info,
        ...billing,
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
                attempt,
                idempotencyKey,
                budget,
                reserve = 10000,
            }: {
                readonly image?: boolean;
                readonly attempt?: string | undefined;
                readonly idempotencyKey?: string | undefined;
                readonly budget?: Parameters<typeof quote>[1];
                readonly reserve?: number;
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
                // The same operation may be retried after a renewal. Admission holds the write lock.
                const imageKey = idempotencyKey ? hash(idempotencyKey) : null;
                if (imageKey && ledger.repeatedOperation(id, imageKey)) {
                    throw failure(image ? "duplicate_image_request" : "duplicate_request", 409);
                }

                const result = quote(funds(p, held(p.id)), budget, reserve);
                if (result.kind === "denied") {
                    throw failure(result.code, result.status);
                }
                const at = now();
                ledger.reserve(request, p.id, model, at, imageKey, result.reserve, at + leaseMs);
                if (attempt && !ledger.registerDelivery(request, attempt)) {
                    throw failure("duplicate_request", 409);
                }
                return { limit: result.limit, reserve: result.reserve };
            });
        },
        refresh(request: string) {
            return ledger.refresh(request, now() + leaseMs, now());
        },
        close() {
            clearInterval(cleanup);
            stopRetries();
            ledger.close();
        },
    };
}
