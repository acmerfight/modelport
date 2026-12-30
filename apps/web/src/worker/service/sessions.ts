import { z } from "zod";
import { credentials, passwordChange } from "../../shared/contracts/api.ts";
import type { Actor, Settings, Store } from "../contracts/ports.ts";
import { Fault } from "../domain/error.ts";
import { digest, hashPassword, token, verify, verifyAccess } from "../domain/secrets.ts";

import { type Access, parse, role } from "./access.ts";
export function sessions(store: Store, config: Settings, { limit, stamp }: Access) {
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
            // 旧版签发的临时密码仅在原有效期内可转为登录密码，也兼容已打开的旧版改密页。
            if (user.temporary_until !== null) {
                if (user.temporary_until <= Date.now()) {
                    throw new Fault(401, "expired_password");
                }
                if (data.newPassword === data.password) {
                    throw new Fault(400, "different_password");
                }
                const hash = data.newPassword ? await hashPassword(data.newPassword) : user.password;
                if (!(await store.replacePassword(user, hash))) {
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
    };
}
