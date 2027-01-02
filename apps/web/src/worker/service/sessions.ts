import { credentials, passwordChange } from "../../shared/contracts/api.ts";
import type { Actor, Settings, Store } from "../contracts/ports.ts";
import { Fault } from "../domain/error.ts";
import { type Access, parse, role } from "./access.ts";
import { digest, hashPassword, token, verify } from "./secrets.ts";
export function sessions(store: Store, config: Settings, { limit, stamp }: Access) {
    return {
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
                      version: 1,
                      password: await hashPassword(config.admin),
                  }
                : await store.login(data.name);
            const valid = await verify(data.password, user?.password ?? "");
            if (!user || !valid) {
                throw new Fault(401, "bad_login");
            }
            const value = token();
            const lifetimeSeconds = (admin ? 8 : 30 * 24) * 3600;
            const expiresAt = Date.now() + lifetimeSeconds * 1000;
            if (!(await store.open(user, await digest(value), admin ? await stamp() : "", expiresAt))) {
                throw new Fault(401, "bad_login");
            }
            return {
                account: { name: user.name, admin, email: user.email },
                value,
                maxAgeSeconds: admin ? null : lifetimeSeconds,
            };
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
    };
}
