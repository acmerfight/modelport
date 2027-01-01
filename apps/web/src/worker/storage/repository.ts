import { z } from "zod";
import {
    account,
    citations,
    claimMs,
    history,
    labels,
    members,
    mode,
    preferences,
    sourceGroupLimit,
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
// D1 连续存放两组链接，拆分后由历史契约分别校验数量和内容。
const storedLinks = z.array(z.unknown()).max(2 * sourceGroupLimit);
const summary = threads.element.extend({
    file: z.string().nullable(),
    drawing: z.number(),
    named: z.string().nullable(),
});
const login = row.extend({ password: z.string() });
const live = `EXISTS(SELECT 1 FROM sessions s LEFT JOIN members u ON u.name=s.name
WHERE s.token=? AND s.name=? AND s.expires>? AND (s.name='admin' OR (u.email IS NOT NULL AND u.access='active' AND u.version=s.version)))`;
// 标题只描述首个问题的开头。问题改写后旧标题自动失效，无需另行清理。
const subjectLength = 600;
const subject = `substr(t.question,1,${subjectLength})`;
const generated = `SELECT g.title FROM generated_titles g JOIN turns t ON t.owner=g.owner AND t.chat=g.chat AND t.seq=0
 AND ${subject}=g.subject WHERE g.owner=? AND g.chat=`;
const fileLabels = (files: readonly { readonly name: string; readonly kind: string }[]) =>
    JSON.stringify(files.map(({ name, kind }) => ({ name, kind })));
const auth = (a: Actor) => [a.token, a.name, Date.now()];
export function repository<S extends Statement>(db: Database<S>): Store {
    const stmt = (sql: string, ...args: Value[]) => db.prepare(sql).bind(...args);
    const changed = async (s: Statement) => (await s.run()).meta.changes > 0;
    async function saved(a: Actor, attempt: string) {
        return (
            (await stmt(
                `SELECT 1 FROM turns WHERE owner=? AND attempt=? AND stopped=0 AND ${live}`,
                a.name,
                attempt,
                ...auth(a),
            ).first()) !== null
        );
    }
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
        async prefer(a, { model, reasoning_effort: effort, order }) {
            const writer = order?.writer ?? "";
            const sequence = order?.sequence ?? 0;
            // 只有同一页的写入有先后序号。其他设备和旧客户端仍可正常更新。
            const selection = stmt(
                `INSERT INTO model_selection(owner,model,writer,sequence) SELECT ?,?,?,? WHERE ${live}
                ON CONFLICT(owner) DO UPDATE SET model=excluded.model,writer=excluded.writer,sequence=excluded.sequence
                WHERE excluded.writer='' OR writer IS NOT excluded.writer OR sequence<excluded.sequence`,
                a.name,
                model,
                writer,
                sequence,
                ...auth(a),
            );
            const guard = `EXISTS(SELECT 1 FROM model_selection WHERE owner=? AND model=? AND writer=? AND sequence=?) AND ${live}`;
            const params = [a.name, model, writer, sequence, ...auth(a)];
            const batch = [selection];
            if (effort !== undefined) {
                batch.push(
                    effort === null
                        ? stmt(
                              `DELETE FROM model_efforts WHERE owner=? AND model=? AND ${guard}`,
                              a.name,
                              model,
                              ...params,
                          )
                        : stmt(
                              `INSERT INTO model_efforts(owner,model,effort) SELECT ?,?,? WHERE ${guard}
                    ON CONFLICT(owner,model) DO UPDATE SET effort=excluded.effort`,
                              a.name,
                              model,
                              effort,
                              ...params,
                          ),
                );
            }
            const [result] = await db.batch(batch);
            return result?.meta.changes === 1 || (await stmt(`SELECT 1 WHERE ${live}`, ...auth(a)).first()) !== null;
        },
        async threads(a, keyword) {
            // 在分组后筛选，匹配追问时仍保留首轮标题和最后更新时间。
            const filter = keyword
                ? `HAVING max(instr(lower(question),lower(?))>0 OR instr(lower(answer),lower(?))>0 OR
 EXISTS(SELECT 1 FROM json_each(attachments) f WHERE instr(lower(json_extract(f.value,'$.name')),lower(?))>0)
 OR instr(lower(coalesce(named,'')),lower(?))>0)`
                : "";
            const data = await stmt(
                `WITH visible AS (
 SELECT chat,seq,question,answer,attachments,started,0 AS drawing FROM turns WHERE owner=?
 UNION ALL SELECT c.chat,c.seq,c.question,'',c.files,c.started,1 FROM generation_claims c
 JOIN sessions s ON s.token=c.session AND s.name=c.owner
 WHERE c.owner=? AND c.model IS NOT NULL AND c.started>? AND s.expires>? AND s.version=?
)
 SELECT chat id,substr(max(CASE WHEN seq=0 THEN question END),1,128) title,
 max(CASE WHEN seq=0 THEN json_extract(attachments,'$[0].name') END) file,max(started) updated,max(drawing) drawing,
 coalesce((SELECT title FROM chat_titles n WHERE n.owner=? AND n.chat=visible.chat),(${generated}visible.chat)) named FROM visible
 WHERE ${live} GROUP BY chat ${filter} ORDER BY updated DESC LIMIT 200`,
                a.name,
                a.name,
                Date.now() - claimMs,
                Date.now(),
                a.version,
                a.name,
                a.name,
                ...auth(a),
                ...(keyword ? [keyword, keyword, keyword, keyword] : []),
            ).all();
            return summary
                .array()
                .parse(data.results)
                .map(({ id, title, file, updated, drawing, named }) => ({
                    ...(drawing ? { pending: true } : {}),
                    id,
                    title: named ?? conversationTitle(title, file),
                    updated,
                }));
        },
        async turns(a, id) {
            const data = await stmt(
                `SELECT t.seq,t.question,t.answer,t.model,t.attachments,t.stopped,
                   CASE WHEN t.jpeg IS NOT NULL THEN t.attempt END image,
                   (SELECT json_group_array(json_object('url',url,'title',title)) FROM
                      (SELECT url,title FROM turn_sources WHERE attempt=t.attempt ORDER BY slot)) links,
                   (SELECT json_group_array(json_object('source',source,'start',start,'end',end)) FROM
                      (SELECT source,start,end FROM turn_citations WHERE attempt=t.attempt ORDER BY start,end,source)) anchors
                 FROM turns t WHERE t.owner=? AND t.chat=? AND ${live} ORDER BY t.seq`,
                a.name,
                id,
                ...auth(a),
            ).all();
            return history.parse(
                data.results.map((item) => {
                    const row = z
                        .object({
                            attachments: z.string(),
                            links: z.string(),
                            anchors: z.string(),
                            image: z.string().nullable(),
                            stopped: z.int(),
                        })
                        .passthrough()
                        .parse(item);
                    const anchors = citations.parse(JSON.parse(row.anchors));
                    const links = storedLinks.parse(JSON.parse(row.links));
                    const cited = new Set(anchors.map((anchor) => anchor.source)).size;
                    return {
                        ...row,
                        image: row.image ?? undefined,
                        stopped: row.stopped ? true : undefined,
                        sources: cited ? links.slice(0, cited) : undefined,
                        references: links.length > cited ? links.slice(cited) : undefined,
                        citations: anchors.length ? anchors : undefined,
                        files: labels.parse(JSON.parse(row.attachments)),
                    };
                }),
            );
        },
        async rename(a, id, title) {
            const owned = `${live} AND EXISTS(SELECT 1 FROM turns WHERE owner=? AND chat=?)`;
            if (title) {
                return changed(
                    stmt(
                        `INSERT INTO chat_titles(owner,chat,title) SELECT ?,?,? WHERE ${owned}
 ON CONFLICT(owner,chat) DO UPDATE SET title=excluded.title`,
                        a.name,
                        id,
                        title,
                        ...auth(a),
                        a.name,
                        id,
                    ),
                );
            }
            await stmt(
                `DELETE FROM chat_titles WHERE owner=? AND chat=? AND ${owned}`,
                a.name,
                id,
                ...auth(a),
                a.name,
                id,
            ).run();
            return (await stmt(`SELECT 1 WHERE ${owned}`, ...auth(a), a.name, id).first()) !== null;
        },
        async topic(a, id) {
            const row = await stmt(
                `SELECT * FROM (SELECT ${subject} question,json_extract(t.attachments,'$[0].name') file,
                   (SELECT substr(d.answer,1,${subjectLength}) FROM turns d WHERE d.owner=t.owner AND d.chat=t.chat AND d.stopped=0
                    ORDER BY d.seq LIMIT 1) answer
                 FROM turns t WHERE t.owner=? AND t.chat=? AND t.seq=0 AND ${live}
                 AND NOT EXISTS(SELECT 1 FROM chat_titles WHERE owner=t.owner AND chat=t.chat)
                 AND NOT EXISTS(SELECT 1 FROM generated_titles WHERE owner=t.owner AND chat=t.chat AND subject=${subject}))
                 WHERE answer IS NOT NULL`,
                a.name,
                id,
                ...auth(a),
            ).first();
            return z
                .object({ question: z.string(), file: z.string().nullable(), answer: z.string() })
                .nullable()
                .parse(row);
        },
        async saveTitle(a, binding, { chat, subject: described, attempt, title }) {
            const now = Date.now();
            const [written] = await db.batch([
                stmt(
                    `INSERT INTO generated_titles(owner,chat,subject,attempt,title)
                     SELECT t.owner,t.chat,?,?,? FROM turns t JOIN members m ON m.name=t.owner
                     WHERE t.owner=? AND t.chat=? AND t.seq=0 AND ${subject}=? AND m.digest=? AND ${live}
                     AND NOT EXISTS(SELECT 1 FROM chat_titles WHERE owner=t.owner AND chat=t.chat)
                     ON CONFLICT(owner,chat) DO UPDATE SET subject=excluded.subject,attempt=excluded.attempt,title=excluded.title
                     WHERE generated_titles.subject<>excluded.subject`,
                    described,
                    attempt,
                    title,
                    a.name,
                    chat,
                    described,
                    binding,
                    ...auth(a),
                ),
                // 与标题同一事务记录回执。标题可见就一定会确认扣费，没保存就不扣。
                stmt(
                    `INSERT INTO delivery_receipts(owner,attempt,created,retry_at)
                     SELECT owner,attempt,?,? FROM generated_titles WHERE owner=? AND attempt=?`,
                    now,
                    now,
                    a.name,
                    attempt,
                ),
            ]);
            return written?.meta.changes === 1;
        },
        async remove(a, id, revision) {
            // 标题随对话一起删除。对话仍在时保留。
            const untitle = ["chat_titles", "generated_titles"].map((table) =>
                stmt(
                    `DELETE FROM ${table} WHERE owner=? AND chat=? AND NOT EXISTS(SELECT 1 FROM turns WHERE owner=? AND chat=?)`,
                    a.name,
                    id,
                    a.name,
                    id,
                ),
            );
            if (revision !== undefined) {
                const [removed] = await db.batch([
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
                    ...untitle,
                ]);
                if (removed?.meta.changes) {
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
                ...untitle,
            ]);
            return results.slice(0, 2).some((result) => result.meta.changes > 0) ? "deleted" : "missing";
        },
        claim(a, t) {
            const now = Date.now();
            return changed(
                stmt(
                    `INSERT INTO generation_claims(owner,chat,seq,attempt,started,question,session,request)
 SELECT ?,?,?,?,?,?,?,? WHERE ${live} AND (SELECT count(*) FROM turns WHERE owner=? AND chat=?)=?
 ON CONFLICT(owner,chat) DO UPDATE SET seq=excluded.seq,attempt=excluded.attempt,started=excluded.started,question=excluded.question,
 session=excluded.session,request=excluded.request,model=NULL,files=NULL,mode=NULL,recover_at=NULL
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
                    t.revision + (t.replace ? 1 : 0),
                    now - claimMs,
                    a.version,
                    now,
                ),
            );
        },
        async receipts(at) {
            const data = await stmt(
                `UPDATE delivery_receipts SET retry_at=?
               WHERE attempt IN (SELECT r.attempt FROM delivery_receipts r JOIN members m ON m.name=r.owner
               WHERE r.retry_at<=? AND m.access='active' ORDER BY r.retry_at LIMIT 12)
               RETURNING owner,attempt,(SELECT cipher FROM members WHERE name=delivery_receipts.owner) cipher`,
                at + 30000,
                at,
            ).all();
            return z.array(z.object({ owner: z.string(), attempt: z.uuid(), cipher: z.string() })).parse(data.results);
        },
        async acknowledged(attempt) {
            await stmt("DELETE FROM delivery_receipts WHERE attempt=?", attempt).run();
        },
        async deliveries(at, owner) {
            const data = await stmt(
                `UPDATE generation_claims SET recover_at=? WHERE attempt IN (
                 SELECT c.attempt FROM generation_claims c JOIN members m ON m.name=c.owner JOIN sessions s ON s.token=c.session AND s.name=c.owner
                 WHERE c.mode IS NOT NULL AND m.access='active' AND m.version=s.version AND s.expires>? AND c.started>?
                 AND ((?='' AND c.recover_at<=?) OR c.owner=?) ORDER BY c.recover_at LIMIT 8)
                 RETURNING owner,attempt,mode,(SELECT digest FROM members WHERE name=generation_claims.owner) digest,
                 (SELECT cipher FROM members WHERE name=generation_claims.owner) cipher`,
                at + 30000,
                at,
                at - claimMs,
                owner ?? "",
                at,
                owner ?? "",
            ).all();
            return z
                .array(z.object({ owner: z.string(), attempt: z.uuid(), mode, digest: z.string(), cipher: z.string() }))
                .parse(data.results);
        },
        async saveResult(owner, binding, attempt, result) {
            const { answer } = result;
            if (!result.jpeg && !answer.trim()) {
                return false;
            }
            const now = Date.now();
            const [written] = await db.batch([
                stmt(
                    // 序号只会与正在替换的末轮重合。级联删除旧回答的来源和引用。
                    `INSERT OR REPLACE INTO turns(owner,chat,seq,attempt,started,question,answer,model,attachments,jpeg)
 SELECT c.owner,c.chat,c.seq,c.attempt,c.started,c.question,?,c.model,c.files,NULLIF(?,'')
 FROM generation_claims c JOIN members m ON m.name=c.owner JOIN sessions s ON s.token=c.session AND s.name=c.owner
 WHERE c.owner=? AND c.attempt=? AND m.digest=? AND m.access='active' AND m.version=s.version
 AND s.expires>? AND c.started>? AND c.model IS NOT NULL`,
                    answer,
                    result.jpeg ?? "",
                    owner,
                    attempt,
                    binding,
                    now,
                    now - claimMs,
                ),
                stmt(
                    `INSERT INTO turn_sources(attempt,slot,url,title)
                     SELECT t.attempt,j.key,json_extract(j.value,'$.url'),json_extract(j.value,'$.title')
                     FROM turns t JOIN generation_claims c ON c.attempt=t.attempt AND c.owner=t.owner,
                     json_each(?) j WHERE t.owner=? AND t.attempt=?`,
                    JSON.stringify([...result.sources, ...result.references]),
                    owner,
                    attempt,
                ),
                stmt(
                    `INSERT INTO turn_citations(attempt,source,start,end)
                     SELECT t.attempt,json_extract(j.value,'$.source'),json_extract(j.value,'$.start'),json_extract(j.value,'$.end')
                     FROM turns t JOIN generation_claims c ON c.attempt=t.attempt AND c.owner=t.owner,
                     json_each(?) j WHERE t.owner=? AND t.attempt=?`,
                    JSON.stringify(result.citations),
                    owner,
                    attempt,
                ),
                // 同一事务内记录交付凭据。删除对话不会撤回已完成的交付。
                stmt(
                    `INSERT INTO delivery_receipts(owner,attempt,created,retry_at)
                    SELECT t.owner,t.attempt,?,? FROM turns t JOIN generation_claims c ON c.attempt=t.attempt AND c.owner=t.owner
                    WHERE t.owner=? AND t.attempt=?`,
                    now,
                    now,
                    owner,
                    attempt,
                ),
                stmt(
                    "DELETE FROM generation_claims WHERE owner=? AND attempt=? AND EXISTS(SELECT 1 FROM turns WHERE attempt=?)",
                    owner,
                    attempt,
                    attempt,
                ),
            ]);
            if (written?.meta.changes === 1) {
                return true;
            }
            // 并发恢复与正常流提交可能同时完成。
            return (
                (await stmt(
                    `SELECT 1 FROM turns t JOIN members m ON t.owner=m.name WHERE t.owner=? AND t.attempt=? AND t.stopped=0 AND coalesce(t.jpeg,'')=? AND m.digest=? AND m.access='active'`,
                    owner,
                    attempt,
                    result.jpeg ?? "",
                    binding,
                ).first()) !== null
            );
        },
        async pending(a, t, delivery) {
            if (delivery) {
                return changed(
                    stmt(
                        `UPDATE generation_claims SET model=?,files=?,mode=?,recover_at=?
                    WHERE owner=? AND attempt=? AND session=? AND ${live}`,
                        delivery.model,
                        fileLabels(delivery.files),
                        delivery.mode,
                        Date.now(),
                        a.name,
                        t.unique,
                        a.token,
                        ...auth(a),
                    ),
                );
            }
            return (
                (await stmt(
                    `SELECT 1 FROM generation_claims WHERE owner=? AND chat=? AND attempt=? AND ${live}`,
                    a.name,
                    t.id,
                    t.unique,
                    ...auth(a),
                ).first()) !== null || saved(a, t.unique)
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
        async cancel(a, { id, revision, request_id }, answer) {
            const claimed = await stmt(
                `SELECT attempt,model FROM generation_claims WHERE owner=? AND chat=? AND seq=? AND session=? AND request=? AND ${live}`,
                a.name,
                id,
                revision,
                a.token,
                request_id,
                ...auth(a),
            ).first();
            if (claimed) {
                const { attempt, model } = z.object({ attempt: z.uuid(), model: z.string().nullable() }).parse(claimed);
                const release = stmt("DELETE FROM generation_claims WHERE attempt=?", attempt);
                // 占用与已读正文在同一事务里交接，迟到的完整结果不能再写入。
                const keep = stmt(
                    `INSERT OR REPLACE INTO turns(owner,chat,seq,attempt,started,question,answer,model,attachments,stopped)
 SELECT owner,chat,seq,attempt,started,question,?,model,files,1 FROM generation_claims WHERE attempt=? AND model IS NOT NULL`,
                    answer ?? "",
                    attempt,
                );
                const results = await db.batch(answer ? [keep, release] : [release]);
                if (results.at(-1)?.meta.changes === 1) {
                    return model ? { attempt } : "cancelled";
                }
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
            await stmt("DELETE FROM delivery_receipts WHERE created<?", Date.now() - 86400000).run();
            await stmt("DELETE FROM sessions WHERE expires<=?", Date.now()).run();
            await stmt("DELETE FROM attempts WHERE until_ms<=?", Date.now()).run();
            await stmt("DELETE FROM generation_claims WHERE started<?", Date.now() - claimMs).run();
        },
    };
}
