import { edit, enrollment, nameSchema } from "../../shared/contracts/api.ts";
import type { Actor, Provider, Settings, Store } from "../contracts/ports.ts";
import { Fault } from "../domain/error.ts";
import { type Access, parse, role } from "./access.ts";
import { hashPassword, protect, reveal, token, webKey } from "./secrets.ts";
export function members(store: Store, port: Provider, config: Settings, { stamp, readPlan, secret }: Access) {
    return {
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
            if (!(await store.add(a, name, email, hash, await protect(config.secret, name, web)))) {
                throw new Fault(409, "bound");
            }
            return { email, password, key: result.key, api: result.api, base: port.base };
        },
        async keyStatus(a: Actor, raw: string, signal: AbortSignal, versioned: boolean) {
            role(a, true);
            const name = parse(nameSchema, raw);
            const id = Number(name.slice(2));
            return readPlan(a, name, async (web) => {
                const result = await port.manage({ web, id, action: "status", versioned }, signal);
                if (result.id !== id) {
                    throw new Fault(409, "bound");
                }
                if (!versioned) {
                    return { api: result.api };
                }
                if (result.keyVersion === undefined) {
                    throw new Fault(409, "key_changed");
                }
                return { api: result.api, keyVersion: result.keyVersion };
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
                if (!(await store.reset(a, name, await hashPassword(password)))) {
                    throw new Fault(409, "bound");
                }
                return { password };
            }
            const id = Number(name.slice(2));
            if ("api" in action) {
                const web = await secret(a, name);
                const result = await port.manage(
                    { id, web, action: action.api, keyVersion: action.keyVersion },
                    signal,
                );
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
    };
}
