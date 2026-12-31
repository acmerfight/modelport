// Run only against a disposable member. No response bodies, cookies, passwords or keys in logs.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";

type Session = { readonly cookie: string; readonly name: string };
type Query = (
    sql: string,
    params: readonly string[],
) => Promise<readonly { readonly name: string; readonly access: string }[]>;
function ensure(ok: unknown, code: string): asserts ok {
    if (!ok) {
        throw new Error(code);
    }
}

export async function verifyDelivery(
    origin: string,
    base: string,
    admin: string,
    query: Query,
    dir: string,
    cleanup: boolean,
) {
    const file = join(dir, "delivery-trial");
    if (cleanup && !existsSync(file)) {
        return;
    }
    const id = cleanup ? readFileSync(file, "utf8") : randomUUID();
    ensure(/^[a-f0-9-]{36}$/.test(id), "invalid_trial");
    const email = "qa-delivery-" + id + "@example.test";
    const call = async (session: Session | undefined, path: string, body?: object, request?: string) => {
        return fetch(origin + "/api" + path, {
            method: body ? "POST" : "GET",
            body: body ? JSON.stringify(body) : undefined,
            headers: {
                Origin: origin,
                "X-Chat": "1",
                "Content-Type": "application/json",
                ...(session ? { Cookie: session.cookie, "X-Account": session.name } : {}),
                ...(request ? { "X-Request-ID": request } : {}),
            },
            redirect: "error",
            signal: AbortSignal.timeout(path === "/chats" ? 360000 : 20000),
        });
    };
    async function login(name: string, password: string) {
        const response = await call(undefined, "/login", { name, password });
        const cookie = response.headers.get("set-cookie")?.split(";")[0];
        ensure(response.ok && cookie, "login_failed");
        return { cookie, name: (await response.json()).name };
    }
    const usage = (key: string) =>
        fetch(base + "/usage", {
            headers: { Authorization: "Bearer " + key },
            redirect: "error",
            signal: AbortSignal.timeout(15000),
        });
    const owner = await login("admin", admin);
    let credential: string | undefined;
    async function remove() {
        const [member] = await query("SELECT name,access FROM members WHERE email=?", [email]);
        if (!member) {
            return;
        }
        ensure(/^m-[1-9][0-9]*$/.test(member.name), "invalid_member");
        const path = "/members/" + member.name;
        if (member.access === "active") {
            const status = await call(owner, path + "/key?versioned=1");
            ensure(status.ok, "key_status_failed");
            const { api, keyVersion } = await status.json();
            if (api) {
                ensure((await call(owner, path, { api: "revoke", keyVersion })).status === 200, "revocation_failed");
            }
        }
        if (member.access !== "disabled") {
            ensure((await call(owner, path, { active: false })).status === 204, "disable_failed");
        }
        if (credential) {
            const denied = await usage(credential);
            await denied.body?.cancel();
            ensure(denied.status === 401, "trial_still_active");
            console.log("Delivery trial revoked, verified HTTP 401");
        }
        // Every deletion is scoped to the exact random email, ID and committed suspension.
        const match = "SELECT name FROM members WHERE email=? AND name=? AND access='disabled'";
        const args = [email, member.name];
        for (const table of ["sessions", "delivery_receipts", "generation_claims", "turns"]) {
            const field = table === "sessions" ? "name" : "owner";
            await query("DELETE FROM " + table + " WHERE " + field + " IN (" + match + ")", args);
        }
        const removed = await query("DELETE FROM members WHERE name IN (" + match + ") RETURNING name", args);
        ensure(removed[0]?.name === member.name, "cleanup_failed");
        console.log("Removed disposable Web account, session and trial content");
    }
    try {
        if (cleanup) {
            return;
        }
        writeFileSync(file, id, { flag: "wx", mode: 0o600 });
        const registration = await call(owner, "/members", { email, verified: true, api: true, points: 180 });
        ensure(registration.status === 201, "enrollment_failed");
        const trial = await registration.json();
        ensure(trial.email === email && /^sk-month-[a-f0-9]{64}$/.test(trial.key), "invalid_trial");
        credential = trial.key;
        const member = await login(email, trial.password);
        const chat = {
            id,
            model: "gpt-6.3-astra",
            revision: 0,
            mode: "image",
            text: "Draw one red apple on a plain blue background, without text.",
        };
        const catalog = await call(member, "/models?details=1");
        ensure(catalog.ok, "catalog_failed");
        const { items } = await catalog.json();
        ensure(Array.isArray(items), "invalid_catalog");
        let hasHigh = false;
        for (const item of items) {
            ensure(
                Array.isArray(item.reasoning_efforts) &&
                    !item.reasoning_efforts.includes("persistent") &&
                    item.default_effort !== "persistent" &&
                    item.preferred_effort !== "persistent",
                "invalid_web_effort",
            );
            if (item.id === chat.model && item.reasoning_efforts.includes("high")) {
                hasHigh = true;
            }
        }
        ensure(hasHigh, "missing_high_effort");
        console.log("Verified Web reasoning catalog excludes persistent and retains high");
        const request = randomUUID();
        const stream = await call(member, "/chats", chat, request);
        ensure(stream.ok && (await stream.text()).includes('"type":"done"'), "drawing_failed");
        const history = await (await call(member, "/chats/" + id)).json();
        ensure(history.length === 1 && /^[a-f0-9-]{36}$/.test(history[0].image), "missing_turn");
        const image = await call(member, "/images/" + history[0].image);
        const jpeg = Buffer.from(await image.arrayBuffer());
        ensure(
            image.ok &&
                jpeg.length > 1024 &&
                jpeg.readUInt16BE(0) === 0xffd8 &&
                jpeg.readUInt16BE(jpeg.length - 2) === 0xffd9,
            "missing_jpeg",
        );
        const bill = async () => {
            const r = await usage(trial.key);
            ensure(r.ok, "usage_failed");
            const summary = await r.json();
            ensure(
                summary.image_generation.count === 1 &&
                    summary.tokens.requests === 1 &&
                    summary.pending === 0 &&
                    summary.reserved_points === 0 &&
                    summary.used_points > 0,
                "unexpected_bill",
            );
            return summary.used_points;
        };
        const points = await bill();
        const replay = await call(member, "/chats", chat, request);
        await replay.body?.cancel();
        ensure(replay.status === 409 && (await bill()) === points, "unexpected_replay");
        console.log("Verified one saved JPEG, one debit, replay rejected, pending 0, reserved 0");
    } finally {
        try {
            if (existsSync(file)) {
                await remove();
                unlinkSync(file);
            }
        } finally {
            await call(owner, "/logout", {});
        }
    }
}

if (import.meta.main) {
    const endpoint =
        "https://api.cloudflare.com/client/v4/accounts/" +
        env.CLOUDFLARE_ACCOUNT_ID +
        "/d1/database/" +
        env.D1_DATABASE_ID +
        "/query";
    const query: Query = async (sql, params) => {
        const res = await fetch(endpoint, {
            method: "POST",
            headers: { Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN, "Content-Type": "application/json" },
            body: JSON.stringify({ sql, params }),
            signal: AbortSignal.timeout(15000),
            redirect: "error",
        });
        const data = await res.json();
        ensure(
            res.ok && data.success && data.result?.[0]?.success && Array.isArray(data.result[0].results),
            "d1_failed",
        );
        return data.result[0].results;
    };
    ensure(
        env.RUNNER_TEMP &&
            env.ADMIN_PASSWORD &&
            env.WEB_HOST &&
            /^[a-z0-9.-]+$/.test(env.WEB_HOST) &&
            env.MODELPORT_URL &&
            /^https:\/\/[a-z0-9.-]+\/v1$/.test(env.MODELPORT_URL),
        "invalid_settings",
    );
    try {
        await verifyDelivery(
            "https://" + env.WEB_HOST,
            env.MODELPORT_URL,
            env.ADMIN_PASSWORD,
            query,
            env.RUNNER_TEMP,
            process.argv[2] === "--cleanup",
        );
    } catch (error) {
        console.error(
            error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : "delivery_verification_failed",
        );
        process.exitCode = 1;
    }
}
