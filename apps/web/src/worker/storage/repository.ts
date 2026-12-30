import { z } from "zod";
import {
    account,
    claimMs,
    history,
    labels,
    members,
    preferences,
    sources,
    threads,
} from "../../shared/contracts/api.ts";
import { conversationTitle } from "../../shared/locale/zh.ts";
import type { Actor, Store } from "../contracts/ports.ts";

type Value = string | number;
type Statement = {
    readonly first: () => Promise<unknown>;
    readonly all: () => Promise<{ readonly results: readonly unknown[] }>;
    readonly run: () => Promise<{ readonly meta: { readonly changes: number } }>;
};
export type Database<S extends Statement = Statement> = {
    readonly prepare: (sql: string) => Statement & { readonly bind: (...args: readonly Value[]) => S };
    readonly batch: (statements: readonly S[]) => Promise<readonly { readonly meta: { readonly changes: number } }[]>;
};
const row = z.object({ name: z.string(), email: z.string().nullable(), version: z.number() });
const summary = threads.element.extend({ file: z.string().nullable() });
const login = row.extend({ password: z.string() });
const live = `EXISTS(SELECT 1 FROM sessions s LEFT JOIN members u ON u.name=s.name
WHERE s.token=? AND s.name=? AND s.expires>? AND (s.name='admin' OR (u.email IS NOT NULL AND u.access='active' AND u.version=s.version)))`;
const auth = (a: Actor) => [a.token, a.name, Date.now()];
export function repository<S extends Statement>(db: Database<S>): Store {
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
                "SELECT 1 FROM members WHERE name=? AND digest=? AND access='active'",
                name,
                digest,
            ).first());
        },
        async login(name) {
            return login
                .nullable()
                .parse(
                    await stmt(
                        "SELECT name,email,password,version FROM members WHERE email=? AND access='active'",
                        name,
                    ).first(),
                );
        },
        replacePassword(user, password, actor) {
            return changed(
                stmt(
                    `UPDATE members SET password=?,version=version+1
                 WHERE name=? AND version=? AND access='active' AND ${live}`,
                    password,
                    user.name,
                    user.version,
                    ...auth(actor),
                ),
            );
        },
        open(user, token, stamp) {
            const admin = user.name === "admin";
            return changed(
                stmt(
                    `INSERT INTO sessions SELECT ?,?,?,?,? WHERE ?=1 OR EXISTS(SELECT 1 FROM members WHERE name=? AND version=? AND access='active')`,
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
                        `SELECT s.name,s.version,u.email FROM sessions s LEFT JOIN members u ON u.name=s.name WHERE s.token=? AND s.expires>? AND ((s.name='admin' AND s.stamp=?) OR (u.email IS NOT NULL AND u.access='active' AND u.version=s.version))`,
                        token,
                        Date.now(),
                        stamp,
                    ).first(),
                );
            return found
                ? { ...account.parse({ ...found, admin: found.name === "admin" }), token, version: found.version }
                : null;
        },
        async close(token) {
            await stmt("DELETE FROM sessions WHERE token=?", token).run();
        },
        async members(a) {
            const data = await stmt(
                `SELECT name,email,created,access,retries FROM members WHERE email IS NOT NULL AND ${live} ORDER BY created DESC`,
                ...auth(a),
            ).all();
            return members.parse(data.results);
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
                    `UPDATE members SET password=?,version=version+1 WHERE name=? AND access='active' AND ${live}`,
                    password,
                    name,
                    ...auth(a),
                ),
            );
        },
        async beginAccess(a, name, enable) {
            // 网关结果尚未确认时，先使旧会话失效，并阻止重新登录。
            const data = await stmt(
                `UPDATE members SET access=?,version=version+1,
                 retry_at=NULLIF(?,0),retries=0
                 WHERE name=? AND (?=0 OR access='disabled') AND ${live} RETURNING version,cipher`,
                enable ? "enabling" : "disabling",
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
                    `UPDATE members SET access=?,retry_at=NULL,retries=0 WHERE name=? AND version=? AND access=? AND ${live}`,
                    enable ? "active" : "disabled",
                    name,
                    version,
                    enable ? "enabling" : "disabling",
                    ...auth(a),
                ),
            );
        },
        async claimSuspensions(at) {
            // 在同一条语句中取出任务并安排下次重试，定时任务中断也不会丢失停用请求。
            const data = await stmt(
                `UPDATE members SET retries=retries+1,
                 retry_at=?+CASE retries WHEN 0 THEN 120000 WHEN 1 THEN 300000 ELSE 900000 END
                 WHERE name IN (SELECT name FROM members
                   WHERE retry_at<=? AND access='disabling'
                   ORDER BY retry_at LIMIT 4)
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
                `UPDATE members SET access='disabled',retry_at=NULL,retries=0
                 WHERE name=? AND version=? AND access='disabling'`,
                name,
                version,
            ).run();
        },
        async binding(a, name) {
            const data = await stmt(
                `SELECT cipher FROM members WHERE name=? AND access='active' AND ${live}`,
                name,
                ...auth(a),
            ).first();
            return z.object({ cipher: z.string() }).nullable().parse(data)?.cipher ?? null;
        },
        async preferences(a) {
            const data = await stmt(
                `SELECT m.model, (SELECT json_group_object(e.model,e.effort) FROM model_efforts e WHERE e.owner=m.owner) AS efforts
               FROM model_selection m WHERE owner=? AND ${live}`,
                a.name,
                ...auth(a),
            ).first();
            if (!data) {
                return {};
            }
            const record = z.object({ model: z.string(), efforts: z.string() }).parse(data);
            return preferences.parse({ model: record.model, efforts: JSON.parse(record.efforts) });
        },
        async prefer(a, { model, reasoning_effort: effort }) {
            const selection = stmt(
                `INSERT INTO model_selection(owner,model) SELECT ?,? WHERE ${live}
               ON CONFLICT(owner) DO UPDATE SET model=excluded.model`,
                a.name,
                model,
                ...auth(a),
            );
            if (effort === undefined) {
                return changed(selection);
            }
            // D1 批次保证选中的模型和当前模型的推理档位一起生效。
            const level =
                effort === null
                    ? stmt(`DELETE FROM model_efforts WHERE owner=? AND model=? AND ${live}`, a.name, model, ...auth(a))
                    : stmt(
                          `INSERT INTO model_efforts(owner,model,effort) SELECT ?,?,? WHERE ${live}
                 ON CONFLICT(owner,model) DO UPDATE SET effort=excluded.effort`,
                          a.name,
                          model,
                          effort,
                          ...auth(a),
                      );
            const [result] = await db.batch([selection, level]);
            return result?.meta.changes === 1;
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
 WHERE owner=? AND ${live} GROUP BY chat ${filter} ORDER BY updated DESC LIMIT 200`,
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
                `SELECT seq,question,answer,model,attachments,sources,CASE WHEN jpeg IS NOT NULL THEN attempt END image FROM turns WHERE owner=? AND chat=? AND ${live} ORDER BY seq`,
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
        async remove(a, id, revision) {
            if (revision !== undefined) {
                const removed = await changed(
                    stmt(
                        `DELETE FROM turns WHERE owner=? AND chat=? AND ${live}
 AND (SELECT count(*) FROM turns WHERE owner=? AND chat=?)=?
 AND NOT EXISTS(SELECT 1 FROM generation_claims WHERE owner=? AND chat=?)`,
                        a.name,
                        id,
                        ...auth(a),
                        a.name,
                        id,
                        revision,
                        a.name,
                        id,
                    ),
                );
                if (removed) {
                    return "deleted";
                }
                const exists = await stmt(
                    `SELECT 1 FROM turns WHERE owner=? AND chat=? AND ${live} LIMIT 1`,
                    a.name,
                    id,
                    ...auth(a),
                ).first();
                return exists ? "changed" : "missing";
            }
            const results = await db.batch([
                stmt(`DELETE FROM generation_claims WHERE owner=? AND chat=? AND ${live}`, a.name, id, ...auth(a)),
                stmt(`DELETE FROM turns WHERE owner=? AND chat=? AND ${live}`, a.name, id, ...auth(a)),
            ]);
            return results.some((result) => result.meta.changes > 0) ? "deleted" : "missing";
        },
        claim(a, t) {
            const now = Date.now();
            return changed(
                stmt(
                    `INSERT INTO generation_claims(owner,chat,seq,attempt,started,question,session,request)
 SELECT ?,?,?,?,?,?,?,? WHERE ${live} AND (SELECT count(*) FROM turns WHERE owner=? AND chat=?)=?
 ON CONFLICT(owner,chat) DO UPDATE SET seq=excluded.seq,attempt=excluded.attempt,started=excluded.started,question=excluded.question,
 session=excluded.session,request=excluded.request
 WHERE generation_claims.started<? OR NOT EXISTS(
 SELECT 1 FROM sessions WHERE token=generation_claims.session AND name=generation_claims.owner AND version=? AND expires>?)`,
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
                    now - claimMs,
                    a.version,
                    now,
                ),
            );
        },
        async pending(a, t) {
            return (
                (await stmt(
                    `SELECT 1 FROM generation_claims WHERE owner=? AND chat=? AND attempt=? AND ${live}`,
                    a.name,
                    t.id,
                    t.unique,
                    ...auth(a),
                ).first()) !== null
            );
        },
        async image(a, id) {
            const row = await stmt(
                `SELECT jpeg FROM turns WHERE owner=? AND attempt=? AND jpeg IS NOT NULL AND ${live}`,
                a.name,
                id,
                ...auth(a),
            ).first();
            return z.object({ jpeg: z.string() }).nullable().parse(row)?.jpeg ?? null;
        },
        async commit(a, t, answer, model, files, result) {
            const [written] = await db.batch([
                stmt(
                    `INSERT INTO turns(owner,chat,seq,attempt,started,question,answer,model,attachments,sources,jpeg)
                SELECT owner,chat,seq,attempt,started,question,?,?,?,?,NULLIF(?,'') FROM generation_claims
                WHERE owner=? AND attempt=? AND session=? AND ${live}`,
                    answer,
                    model,
                    JSON.stringify(files.map(({ name, kind }) => ({ name, kind }))),
                    JSON.stringify(result.sources),
                    result.jpeg ?? "",
                    a.name,
                    t.unique,
                    a.token,
                    ...auth(a),
                ),
                stmt(
                    "DELETE FROM generation_claims WHERE owner=? AND attempt=? AND session=?",
                    a.name,
                    t.unique,
                    a.token,
                ),
            ]);
            return written?.meta.changes === 1;
        },
        async cancel(a, id, revision, requestId) {
            const deleted = await changed(
                stmt(
                    `DELETE FROM generation_claims WHERE owner=? AND chat=? AND seq=? AND session=? AND request=? AND ${live}`,
                    a.name,
                    id,
                    revision,
                    a.token,
                    requestId,
                    ...auth(a),
                ),
            );
            if (deleted) {
                return "cancelled";
            }
            const saved = await stmt(
                `SELECT 1 FROM turns WHERE owner=? AND chat=? AND seq=? AND ${live}`,
                a.name,
                id,
                revision,
                ...auth(a),
            ).first();
            return saved ? "committed" : "absent";
        },
        async release(t) {
            await stmt("DELETE FROM generation_claims WHERE attempt=?", t.unique).run();
        },
        async clean() {
            await stmt("DELETE FROM sessions WHERE expires<=?", Date.now()).run();
            await stmt("DELETE FROM attempts WHERE until_ms<=?", Date.now()).run();
            await stmt("DELETE FROM generation_claims WHERE started<?", Date.now() - claimMs).run();
        },
    };
}
