import { z } from "zod";
import {
    cancellation,
    credentials,
    type EventData,
    edit,
    enrollment,
    entry,
    nameSchema,
    passwordChange,
    preference,
} from "../contracts/api.mts";
import type { Actor, Provider, Settings, Store } from "../contracts/ports.mts";
import { Fault, fault } from "../domain/error.mts";
import { digest, hashPassword, protect, reveal, token, verify, verifyAccess, webKey } from "../domain/secrets.mts";

function parse<T>(schema: z.ZodType<T>, value: unknown) {
    const result = schema.safeParse(value);
    if (!result.success) {
        throw new Fault(400, "invalid");
    }
    return result.data;
}
function role(a: Actor, admin: boolean) {
    if (a.admin !== admin) {
        throw new Fault(403, "forbidden");
    }
}
export function chatService(store: Store, port: Provider, config: Settings, waitUntil: (task: Promise<void>) => void) {
    const stamp = () => digest(config.secret + "\n" + config.admin);
    async function limit(scope: string, max: number) {
        if (!(await store.limit(await digest(scope), max))) {
            throw new Fault(429, "busy");
        }
    }
    async function secret(a: Actor, name: string) {
        const encrypted = await store.binding(a, name);
        if (!encrypted) {
            throw new Fault(403, "forbidden");
        }
        return reveal(config.secret, name, encrypted);
    }
    async function readPlan<T>(a: Actor, name: string, query: (key: string) => Promise<T>) {
        const binding = await store.binding(a, name);
        if (!binding) {
            throw new Fault(403, "forbidden");
        }
        const data = await query(await reveal(config.secret, name, binding));
        const current = await store.binding(a, name);
        if (!current) {
            throw new Fault(401, "login_required");
        }
        if (binding !== current) {
            throw new Fault(409, "plan_changed");
        }
        return data;
    }
    async function catalog(key: string, signal: AbortSignal, details: boolean) {
        const [info, listed, profiles] = await Promise.all([
            port.usage(key, signal),
            port.models(key, signal),
            details ? port.capabilities(key, signal) : [],
        ]);
        const granted = info.allowed_models;
        const ids = info.default_model ? [info.default_model, ...listed] : listed;
        const allowed = [...new Set(ids)].filter((id) => listed.includes(id) && (!granted || granted.includes(id)));
        const choices = allowed.map((id) => {
            const profile = profiles.find((item) => item.id === id);
            const levels = [...new Set(profile?.reasoning_efforts)];
            const preferred = info.default_effort ?? profile?.default_effort;
            return {
                id,
                hosted_tools: profile?.hosted_tools,
                reasoning_efforts: levels,
                default_effort: levels.find((level) => level === preferred) ?? null,
            };
        });
        return { info, allowed, choices };
    }
    const expires = () => Date.now() + 24 * 60 * 60 * 1000;
    return {
        async checkAccess(header: string | null, body: unknown) {
            const { id, digest } = parse(
                z.strictObject({ id: z.int().positive(), digest: z.base64().length(44) }),
                body,
            );
            if (!(await verifyAccess(config.management, header, id, digest))) {
                throw new Fault(401, "forbidden");
            }
            if (!(await store.allowsAccess("m-" + id, digest))) {
                throw new Fault(403, "forbidden");
            }
        },
        async login(body: unknown, ip: string) {
            const data = parse(credentials, body);
            await limit("login:" + ip, 20);
            await limit("account:" + data.name, 20);
            const admin = data.name === "admin";
            if (!config.admin || config.admin.length < 12 || !config.secret || config.secret.length < 32) {
                throw new Fault(503, "configuration");
            }
            const user = admin
                ? {
                      name: "admin",
                      email: null,
                      temporary_until: null,
                      version: 1,
                      password: await hashPassword(config.admin),
                  }
                : await store.login(data.name);
            const valid = await verify(data.password, user?.password ?? "");
            if (!user || !valid) {
                throw new Fault(401, "bad_login");
            }
            let version = user.version;
            if (user.temporary_until !== null) {
                if (user.temporary_until <= Date.now()) {
                    throw new Fault(401, "expired_password");
                }
                if (!data.newPassword) {
                    return { change: true } as const;
                }
                if (data.newPassword === data.password) {
                    throw new Fault(400, "different_password");
                }
                if (!(await store.replacePassword(user, await hashPassword(data.newPassword)))) {
                    throw new Fault(401, "bad_login");
                }
                version++;
            } else if (data.newPassword) {
                throw new Fault(401, "bad_login");
            }
            const value = token();
            if (!(await store.open({ ...user, version }, await digest(value), admin ? await stamp() : ""))) {
                throw new Fault(401, "bad_login");
            }
            return { account: { name: user.name, admin, email: user.email }, value };
        },
        async password(a: Actor, body: unknown) {
            role(a, false);
            const change = parse(passwordChange, body);
            await limit("password:" + a.name, 6);
            const user = a.email ? await store.login(a.email) : null;
            if (!user || user.name !== a.name || !(await verify(change.password, user.password))) {
                throw new Fault(400, "wrong_password");
            }
            if (change.password === change.newPassword) {
                throw new Fault(400, "different_password");
            }
            if (!(await store.replacePassword(user, await hashPassword(change.newPassword), a))) {
                throw new Fault(401, "login_required");
            }
        },
        async current(cookie: string, expected: string | null) {
            const a = cookie ? await store.auth(await digest(cookie), await stamp()) : null;
            if (!a) {
                throw new Fault(401, "login_required");
            }
            if (expected && expected !== a.name) {
                throw new Fault(409, "account_changed");
            }
            return a;
        },
        logout: (a: Actor) => store.close(a.token),
        list(a: Actor) {
            role(a, true);
            return store.members(a);
        },
        async create(a: Actor, body: unknown, signal: AbortSignal) {
            role(a, true);
            const { email, api, points, link } = parse(enrollment, body);
            if ((await store.members(a)).some((u) => u.email === email)) {
                throw new Fault(409, "bound");
            }
            const web = await webKey(config.secret, email);
            const password = token().slice(0, 24);
            const hash = await hashPassword(password);
            if (!(await store.auth(a.token, await stamp()))) {
                throw new Fault(401, "login_required");
            }
            const result = await port.manage({ action: link ? "link" : "open", email, web, api, points }, signal);
            const name = "m-" + result.id;
            if (!(await store.add(a, name, email, hash, expires(), await protect(config.secret, name, web)))) {
                throw new Fault(409, "bound");
            }
            return { email, password, key: result.key, api: result.api, base: port.base };
        },
        async keyStatus(a: Actor, raw: string, signal: AbortSignal) {
            role(a, true);
            const name = parse(nameSchema, raw);
            const id = Number(name.slice(2));
            return readPlan(a, name, async (web) => {
                const result = await port.manage({ web, id, action: "status" }, signal);
                if (result.id !== id) {
                    throw new Fault(409, "bound");
                }
                return { api: result.api };
            });
        },
        async update(a: Actor, raw: string, body: unknown, signal: AbortSignal) {
            role(a, true);
            const name = parse(nameSchema, raw);
            const action = parse(edit, body);
            if (!/^m-[1-9][0-9]*$/.test(name)) {
                throw new Fault(404, "missing");
            }
            if ("reset" in action) {
                const password = token().slice(0, 24);
                if (!(await store.reset(a, name, { password: await hashPassword(password), expires: expires() }))) {
                    throw new Fault(409, "bound");
                }
                return { password };
            }
            const id = Number(name.slice(2));
            if ("api" in action) {
                const web = await secret(a, name);
                const result = await port.manage({ id, web, action: action.api }, signal);
                if (result.id !== id || !(await store.binding(a, name))) {
                    throw new Fault(409, "bound");
                }
                return { key: result.key, api: result.api, base: port.base };
            }
            const pending = await store.beginAccess(a, name, action.active);
            if (!pending) {
                throw new Fault(409, "access_changed");
            }
            try {
                const { version, cipher } = pending;
                const web = await reveal(config.secret, name, cipher);
                const result = await port.manage(
                    { id, web, action: action.active ? "enable" : "disable", version },
                    signal,
                );
                if (result.id !== id || !(await store.finishAccess(a, name, version, action.active))) {
                    throw new Fault(409, "access_changed");
                }
            } catch (error) {
                throw new Fault(502, "access_pending", error);
            }
            return null;
        },
        async usage(a: Actor, signal: AbortSignal, member?: string) {
            role(a, member !== undefined);
            const name = member === undefined ? a.name : parse(nameSchema, member);
            return readPlan(a, name, (key) => port.usage(key, signal));
        },
        async models(a: Actor, signal: AbortSignal, details: boolean) {
            role(a, false);
            const [{ allowed, choices }, saved] = await readPlan(a, a.name, (key) =>
                Promise.all([catalog(key, signal, details), details ? store.preferences(a) : null]),
            );
            if (!saved) {
                return allowed;
            }
            return choices.map((item) => ({
                ...item,
                selected: item.id === saved.model || undefined,
                preferred_effort: item.reasoning_efforts.find((v) => v === saved.efforts?.[item.id]),
            }));
        },
        async prefer(a: Actor, body: unknown) {
            role(a, false);
            const change = parse(preference, body);
            if (!(await store.prefer(a, change))) {
                throw new Fault(401, "login_required");
            }
        },
        threads(a: Actor) {
            role(a, false);
            return store.threads(a);
        },
        search(a: Actor, body: unknown) {
            role(a, false);
            const { q } = parse(z.strictObject({ q: z.string().trim().min(1).max(90) }), body);
            return store.threads(a, q);
        },
        async image(a: Actor, id: string) {
            role(a, false);
            const jpeg = await store.image(a, parse(z.uuid(), id));
            if (!jpeg) {
                throw new Fault(404, "missing");
            }
            return Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0));
        },
        async history(a: Actor, id: string) {
            role(a, false);
            const rows = await store.turns(a, parse(z.uuid(), id));
            if (!rows.length) {
                throw new Fault(404, "missing");
            }
            return rows;
        },
        async remove(a: Actor, id: string) {
            role(a, false);
            if (!(await store.remove(a, parse(z.uuid(), id)))) {
                throw new Fault(404, "missing");
            }
        },
        async cancel(a: Actor, body: unknown) {
            role(a, false);
            const { id, revision, request_id } = parse(cancellation, body);
            await store.cancel(a, id, revision, request_id);
        },
        async send(a: Actor, body: unknown, stop: AbortSignal, requestId: string | null) {
            role(a, false);
            const unique = crypto.randomUUID();
            const input = {
                ...parse(entry, body),
                unique,
                requestId: parse(cancellation.shape.request_id, requestId ?? unique),
            };
            await limit("chat:" + a.name, 30);
            const turns = await store.turns(a, input.id);
            if (turns.length !== input.revision) {
                throw new Fault(409, "changed");
            }
            if (turns.reduce((n, t) => n + t.answer.length + t.question.length, 0) > 180000) {
                throw new Fault(413, "context");
            }
            stop.throwIfAborted();
            const claim = store.claim(a, input);
            const controller = new AbortController();
            const signal = AbortSignal.any([controller.signal, stop]);
            const deadline = setTimeout(() => controller.abort(), 600000);
            let cleanup: Promise<void> | undefined;
            function finish() {
                clearTimeout(deadline);
                stop.removeEventListener("abort", disconnect);
            }
            function release() {
                finish();
                controller.abort();
                cleanup ??= claim.then((claimed) => (claimed ? store.release(input) : undefined));
                return cleanup;
            }
            // 首字返回前还没有响应流，断开时也要等本次占用释放。
            function disconnect() {
                waitUntil(release());
            }
            stop.addEventListener("abort", disconnect, { once: true });
            try {
                if (!(await claim)) {
                    throw new Fault(409, "changed");
                }
                signal.throwIfAborted();
                const key = await secret(a, a.name);
                const { info, allowed, choices } = await catalog(key, signal, true);
                if (info.status !== "active") {
                    throw info.status === "expired" ? new Fault(403, "plan") : new Fault(402, "quota");
                }
                const model = input.model ?? allowed[0];
                if (!model || !allowed.includes(model)) {
                    throw new Fault(403, "model");
                }
                if (
                    input.reasoning_effort &&
                    !choices.find((item) => item.id === model)?.reasoning_efforts.includes(input.reasoning_effort)
                ) {
                    throw new Fault(400, "effort");
                }
                if (!(await store.pending(a, input))) {
                    throw new Fault(403, "forbidden");
                }
                signal.throwIfAborted();
                const tools = choices.find((item) => item.id === model)?.hosted_tools ?? [];
                // 有附件的对话不自动发起外部检索，用户可逐轮明确选择。
                const auto = input.mode === "auto" && !input.files.length && !turns.some((t) => t.files?.length);
                const search = tools.includes("web_search") && (auto || input.mode === "search");
                const image = tools.includes("image_generation") && (auto || input.mode === "image");
                if ((input.mode === "search" && !search) || (input.mode === "image" && !image)) {
                    throw new Fault(400, "tool_unavailable");
                }
                const send = (image: boolean) =>
                    port.send(key, model, input.files, turns, input.text, signal, {
                        effort: input.reasoning_effort,
                        requestId: input.requestId,
                        mode: input.mode,
                        search,
                        image,
                    });
                // 仅当网关明确在预留阶段拒绝时，去掉可选生图。沿用幂等键，绝不重放已开始的生成。
                const source = await send(image).catch(async (error: unknown) => {
                    if (
                        !(
                            auto &&
                            image &&
                            error instanceof Fault &&
                            error.status === 402 &&
                            error.message === "request_exceeds_balance"
                        )
                    ) {
                        throw error;
                    }
                    if (!(await store.pending(a, input))) {
                        throw new Fault(403, "forbidden");
                    }
                    signal.throwIfAborted();
                    return send(false);
                });
                let answer = "";
                let sealed = false;
                let checkAt = 0;
                const close = async () => {
                    if (!sealed) {
                        await release();
                    }
                    await source.return({ sources: [] });
                };
                return {
                    async next(): Promise<EventData> {
                        try {
                            const item = await source.next();
                            signal.throwIfAborted();
                            if (!item.done) {
                                // 首段和长回答途中复核会话，避免每个分片都访问 D1。
                                if (Date.now() >= checkAt) {
                                    if (!(await store.pending(a, input))) {
                                        throw new Fault(403, "forbidden");
                                    }
                                    signal.throwIfAborted();
                                    checkAt = Date.now() + 2000;
                                }
                                if (item.value.type === "status") {
                                    return item.value;
                                }
                                answer += item.value.value;
                                if (answer.length > 200000) {
                                    throw new Fault(502, "incomplete");
                                }
                                return item.value;
                            }
                            if (!answer.trim() && !item.value.jpeg) {
                                throw new Fault(502, "interrupted");
                            }
                            if (!(await store.commit(a, input, answer, model, input.files, item.value))) {
                                throw new Fault(409, "changed");
                            }
                            sealed = true;
                            finish();
                            return {
                                type: "done",
                                sources: item.value.sources.length ? item.value.sources : undefined,
                                image: item.value.jpeg ? unique : undefined,
                            };
                        } catch (error) {
                            await close();
                            return {
                                type: "error",
                                code: error instanceof Fault ? fault(error).message : "interrupted",
                            };
                        }
                    },
                    cancel: close,
                };
            } catch (error) {
                await release();
                throw error;
            }
        },
    };
}
