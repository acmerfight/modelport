import { z } from "zod";
import { history, labels, preferences, sources, threads } from "../../shared/contracts/api.ts";
import { conversationTitle } from "../../shared/locale/zh.ts";
import type { Actor, Store } from "../contracts/ports.ts";

type Value = string | number;
type Statement = {
    readonly bind: (...args: Value[]) => Statement;
    readonly first: () => Promise<unknown>;
    readonly all: () => Promise<{ readonly results: unknown[] }>;
    readonly run: () => Promise<{ readonly meta: { readonly changes: number } }>;
};
export type Database = { readonly prepare: (sql: string) => Statement };
const row = z.object({ name: z.string(), email: z.string().nullable(), version: z.number() });
const summary = threads.element.extend({ file: z.string().nullable() });
const login = row.extend({ password: z.string(), temporary_until: z.number().nullable() });
const member = z.object({
    name: z.string(),
    email: z.string().nullable(),
    created: z.number(),
    active: z.number(),
    pending: z.number(),
    retries: z.int().nonnegative().nullable(),
});
const live = `EXISTS(SELECT 1 FROM sessions s LEFT JOIN members u ON u.name=s.name
WHERE s.token=? AND s.name=? AND s.expires>? AND (s.name='admin' OR (u.email IS NOT NULL AND u.active=1 AND u.version=s.version)))`;
const auth = (a: Actor) => [a.token, a.name, Date.now()];
export function repository(db: Database): Store {
    const stmt = (sql: string, ...args: Value[]) => db.prepare(sql).bind(...args);
    const changed = async (s: Statement) => (await s.run()).meta.changes > 0;
    return {
        async limit(scope, max) {
            const now = Date.now();
            const result = await stmt(
                `INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(scope) DO UPDATE SET
 count=CASE WHEN until_ms<=? THEN 1 ELSE count+1 END,until_ms=CASE WHEN until_ms<=? THEN excluded.until_ms ELSE until_ms END RETURNING count`,
                scope,
                now + 60000,
                now,
                now,
            ).first();
            return z.object({ count: z.number() }).parse(result).count <= max;
        },
        async allowsAccess(name, digest) {
            return !!(await stmt(
                "SELECT 1 FROM members WHERE name=? AND digest=? AND active=1 AND access_pending=0",
                name,
                digest,
            ).first());
        },
        async login(name) {
            return login
                .nullable()
                .parse(
                    await stmt(
                        "SELECT name,email,password,temporary_until,version FROM members WHERE email=? AND active=1",
                        name,
                    ).first(),
                );
        },
        replacePassword(user, password, actor) {
            return changed(
                stmt(
                    `UPDATE members SET password=?,temporary_until=NULL,version=version+1
                 WHERE name=? AND version=? AND active=1 AND ${actor ? live : "temporary_until>?"}`,
                    password,
                    user.name,
                    user.version,
                    ...(actor ? auth(actor) : [Date.now()]),
                ),
            );
        },
        open(user, token, stamp) {
            const admin = user.name === "admin";
            return changed(
                stmt(
                    `INSERT INTO sessions SELECT ?,?,?,?,? WHERE ?=1 OR EXISTS(SELECT 1 FROM members WHERE name=? AND version=? AND active=1)`,
                    token,
                    user.name,
                    user.version,
                    stamp,
                    Date.now() + (admin ? 8 : 168) * 3600000,
                    Number(admin),
                    user.name,
                    user.version,
                ),
            );
        },
        async auth(token, stamp) {
            const found = row
                .nullable()
                .parse(
                    await stmt(
                        `SELECT s.name,s.version,u.email FROM sessions s LEFT JOIN members u ON u.name=s.name WHERE s.token=? AND s.expires>? AND ((s.name='admin' AND s.stamp=?) OR (u.email IS NOT NULL AND u.active=1 AND u.version=s.version))`,
                        token,
                        Date.now(),
                        stamp,
                    ).first(),
                );
            return found ? { ...found, token, admin: found.name === "admin" } : null;
        },
        async close(token) {
            await stmt("DELETE FROM sessions WHERE token=?", token).run();
        },
        async members(a) {
            const data = await stmt(
                `SELECT name,email,active,created,access_pending AS pending,
                 CASE WHEN access_pending=1 AND disable_retry_at IS NOT NULL THEN disable_attempts END AS retries
                 FROM members WHERE email IS NOT NULL AND ${live} ORDER BY created DESC`,
                ...auth(a),
            ).all();
            return member
                .array()
                .parse(data.results)
                .map((m) => ({ ...m, active: m.active === 1, pending: m.pending === 1 }));
        },
        add(a, name, email, password, secret) {
            return changed(
                stmt(
                    `INSERT INTO members(name,email,password,cipher,digest,created) SELECT ?,?,?,?,?,? WHERE ${live} ON CONFLICT DO NOTHING`,
                    name,
                    email,
                    password,
                    secret.cipher,
                    secret.digest,
                    Date.now(),
                    ...auth(a),
                ),
            );
        },
        reset(a, name, password) {
            return changed(
                stmt(
                    `UPDATE members SET password=?,temporary_until=NULL,version=version+1 WHERE name=? AND active=1 AND ${live}`,
                    password,
                    name,
                    ...auth(a),
                ),
            );
        },
        async beginAccess(a, name, enable) {
            // 网关结果尚未确认时，先使旧会话失效，并阻止重新登录。
            const data = await stmt(
                `UPDATE members SET active=0,access_pending=1,version=version+1,
                 disable_retry_at=NULLIF(?,0),disable_attempts=0
                 WHERE name=? AND (?=0 OR (active=0 AND access_pending=0)) AND ${live} RETURNING version,cipher`,
                enable ? 0 : Date.now() + 60000,
                name,
                Number(enable),
                ...auth(a),
            ).first();
            return z.object({ version: z.int().positive(), cipher: z.string() }).nullable().parse(data);
        },
        finishAccess(a, name, version, enable) {
            return changed(
                stmt(
                    `UPDATE members SET active=?,access_pending=0,disable_retry_at=NULL,disable_attempts=0 WHERE name=? AND version=? AND access_pending=1 AND ${live}`,
                    Number(enable),
                    name,
                    version,
                    ...auth(a),
                ),
            );
        },
        async claimSuspensions(at) {
            // 在同一条语句中取出任务并安排下次重试，定时任务中断也不会丢失停用请求。
            const data = await stmt(
                `UPDATE members SET disable_attempts=disable_attempts+1,
                 disable_retry_at=?+CASE disable_attempts WHEN 0 THEN 120000 WHEN 1 THEN 300000 ELSE 900000 END
                 WHERE name IN (SELECT name FROM members
                   WHERE disable_retry_at<=? AND active=0 AND access_pending=1
                   ORDER BY disable_retry_at LIMIT 4)
                 RETURNING name,version,cipher`,
                at,
                at,
            ).all();
            return z
                .array(
                    z.object({
                        name: z.string().regex(/^m-[1-9][0-9]*$/),
                        version: z.int().positive(),
                        cipher: z.string(),
                    }),
                )
                .parse(data.results);
        },
        async confirmSuspension(name, version) {
            await stmt(
                `UPDATE members SET access_pending=0,disable_retry_at=NULL,disable_attempts=0
                 WHERE name=? AND version=? AND active=0 AND access_pending=1 AND disable_retry_at IS NOT NULL`,
                name,
                version,
            ).run();
        },
        async binding(a, name) {
            const data = await stmt(
                `SELECT cipher FROM members WHERE name=? AND active=1 AND ${live}`,
                name,
                ...auth(a),
            ).first();
            return z.object({ cipher: z.string() }).nullable().parse(data)?.cipher ?? null;
        },
        async preferences(a) {
            const data = await stmt(
                `SELECT preferences FROM members WHERE name=? AND ${live}`,
                a.name,
                ...auth(a),
            ).first();
            const value = z.object({ preferences: z.string() }).nullable().parse(data);
            return value ? preferences.catch({}).parse(JSON.parse(value.preferences)) : {};
        },
        prefer(a, { model, reasoning_effort }) {
            // 只合并被修改的档位，避免多个标签页覆盖其他模型的选择。
            const patch = {
                model,
                efforts: reasoning_effort === undefined ? undefined : { [model]: reasoning_effort },
            };
            return changed(
                stmt(
                    `UPDATE members SET preferences=json_patch(preferences,?) WHERE name=? AND ${live}`,
                    JSON.stringify(patch),
                    a.name,
                    ...auth(a),
                ),
            );
        },
        async threads(a, keyword) {
            // 在分组后筛选，匹配追问时仍保留首轮标题和最后更新时间。
            const filter = keyword
                ? `HAVING max(instr(lower(question),lower(?))>0 OR instr(lower(answer),lower(?))>0 OR
 EXISTS(SELECT 1 FROM json_each(attachments) f WHERE instr(lower(json_extract(f.value,'$.name')),lower(?))>0))`
                : "";
            const data = await stmt(
                `SELECT chat id,substr(max(CASE WHEN seq=0 THEN question END),1,128) title,
 max(CASE WHEN seq=0 THEN json_extract(attachments,'$[0].name') END) file,max(started) updated FROM turns
 WHERE owner=? AND answer IS NOT NULL AND ${live} GROUP BY chat ${filter} ORDER BY updated DESC LIMIT 200`,
                a.name,
                ...auth(a),
                ...(keyword ? [keyword, keyword, keyword] : []),
            ).all();
            return summary
                .array()
                .parse(data.results)
                .map(({ id, title, file, updated }) => ({
                    id,
                    title: conversationTitle(title, file),
                    updated,
                }));
        },
        async turns(a, id) {
            const data = await stmt(
                `SELECT seq,question,answer,model,attachments,sources,CASE WHEN jpeg IS NOT NULL THEN attempt END image FROM turns WHERE owner=? AND chat=? AND answer IS NOT NULL AND ${live} ORDER BY seq`,
                a.name,
                id,
                ...auth(a),
            ).all();
            return history.parse(
                data.results.map((item) => {
                    const row = z
                        .object({ attachments: z.string(), sources: z.string(), image: z.string().nullable() })
                        .passthrough()
                        .parse(item);
                    return {
                        ...row,
                        image: row.image ?? undefined,
                        sources: row.sources === "[]" ? undefined : sources.parse(JSON.parse(row.sources)),
                        files: labels.parse(JSON.parse(row.attachments)),
                    };
                }),
            );
        },
        remove(a, id) {
            return changed(stmt(`DELETE FROM turns WHERE owner=? AND chat=? AND ${live}`, a.name, id, ...auth(a)));
        },
        claim(a, t) {
            const now = Date.now();
            // 旧版本没有记录占用会话，仍按原超时时间回收。
            return changed(
                stmt(
                    `INSERT INTO turns(owner,chat,seq,attempt,started,question,pending_session,pending_request)
 SELECT ?,?,?,?,?,?,?,? WHERE ${live} AND (SELECT count(*) FROM turns WHERE owner=? AND chat=? AND answer IS NOT NULL)=?
 ON CONFLICT(owner,chat,seq) DO UPDATE SET attempt=excluded.attempt,started=excluded.started,question=excluded.question,
 pending_session=excluded.pending_session,pending_request=excluded.pending_request
 WHERE turns.answer IS NULL AND (turns.started<? OR (turns.pending_session IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM sessions WHERE token=turns.pending_session AND name=turns.owner AND version=? AND expires>?)))`,
                    a.name,
                    t.id,
                    t.revision,
                    t.unique,
                    now,
                    t.text,
                    a.token,
                    t.requestId,
                    ...auth(a),
                    a.name,
                    t.id,
                    t.revision,
                    now - 660000,
                    a.version,
                    now,
                ),
            );
        },
        async pending(a, t) {
            return (
                (await stmt(
                    `SELECT 1 FROM turns WHERE owner=? AND chat=? AND attempt=? AND answer IS NULL AND ${live}`,
                    a.name,
                    t.id,
                    t.unique,
                    ...auth(a),
                ).first()) !== null
            );
        },
        async image(a, id) {
            const row = await stmt(
                `SELECT jpeg FROM turns WHERE owner=? AND attempt=? AND answer IS NOT NULL AND jpeg IS NOT NULL AND ${live}`,
                a.name,
                id,
                ...auth(a),
            ).first();
            return z.object({ jpeg: z.string() }).nullable().parse(row)?.jpeg ?? null;
        },
        commit(a, t, answer, model, files, result) {
            return changed(
                stmt(
                    `UPDATE turns SET answer=?,model=?,attachments=?,sources=?,jpeg=NULLIF(?,''),pending_session=NULL,pending_request=NULL WHERE owner=? AND attempt=? AND answer IS NULL AND ${live}`,
                    answer,
                    model,
                    JSON.stringify(files.map(({ name, kind }) => ({ name, kind }))),
                    JSON.stringify(result.sources),
                    result.jpeg ?? "",
                    a.name,
                    t.unique,
                    ...auth(a),
                ),
            );
        },
        async cancel(a, id, revision, requestId) {
            await stmt(
                `DELETE FROM turns WHERE owner=? AND chat=? AND seq=? AND answer IS NULL AND pending_session=? AND pending_request=? AND ${live}`,
                a.name,
                id,
                revision,
                a.token,
                requestId,
                ...auth(a),
            ).run();
        },
        async release(t) {
            await stmt("DELETE FROM turns WHERE attempt=? AND answer IS NULL", t.unique).run();
        },
        async clean() {
            await stmt("DELETE FROM sessions WHERE expires<=?", Date.now()).run();
            await stmt("DELETE FROM attempts WHERE until_ms<=?", Date.now()).run();
            await stmt("DELETE FROM turns WHERE answer IS NULL AND started<?", Date.now() - 660000).run();
        },
    };
}
