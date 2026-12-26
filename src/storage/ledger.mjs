import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
export async function openLedger(path) {
    const { DatabaseSync } = await import("node:sqlite");
    if (path !== ":memory:") {
        mkdirSync(new URL(".", pathToFileURLForDb(path)), { recursive: true, mode: 0o700 });
    }
    const db = new DatabaseSync(path);
    if (path !== ":memory:") {
        chmodSync(path, 0o600);
    }
    db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
    // Null means the provider didn't report a detail. Keep historical rows unchanged.
    const columns = new Set(
        db
            .prepare("PRAGMA table_info(debits)")
            .all()
            .map((c) => c.name),
    );
    for (const field of ["written", "write30m", "write12h", "reasoning", "images", "image_tokens", "image_input"]) {
        if (!columns.has(field)) {
            db.exec("ALTER TABLE debits ADD COLUMN " + field + " INTEGER");
        }
    }
    for (const field of ["reserved", "lease_until"]) {
        if (!columns.has(field)) {
            db.exec("ALTER TABLE debits ADD COLUMN " + field + " INTEGER NOT NULL DEFAULT 0");
        }
    }
    if (!columns.has("image_source")) {
        db.exec("ALTER TABLE debits ADD COLUMN image_source TEXT");
    }
    if (!columns.has("image_key")) {
        db.exec("ALTER TABLE debits ADD COLUMN image_key TEXT");
    }
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS image_retries ON debits(period,image_key) WHERE image_key IS NOT NULL");
    const get = (sql, ...args) => db.prepare(sql).get(...args);
    const run = (sql, ...args) => db.prepare(sql).run(...args);
    function transaction(fn) {
        db.exec("BEGIN IMMEDIATE");
        try {
            const result = fn();
            db.exec("COMMIT");
            return result;
        } catch (e) {
            db.exec("ROLLBACK");
            throw e;
        }
    }
    function latest(id) {
        return get("SELECT * FROM periods WHERE member=? ORDER BY starts DESC LIMIT 1", id);
    }

    return {
        transaction,
        latest,
        findMember: (name) => get("SELECT id,revoked FROM members WHERE name=?", name),
        active: (id) => get("SELECT id FROM members WHERE id=? AND revoked=0", id),
        insertMember: (name, keyHash) =>
            run("INSERT INTO members(name,key_hash) VALUES(?,?)", name, keyHash).lastInsertRowid,
        revoke: (id) => run("UPDATE members SET revoked=1 WHERE id=?", id),
        byKey: (key) => get("SELECT id FROM members WHERE key_hash=? AND revoked=0", key)?.id ?? null,
        startPeriod: (id, time, ends, price, allowance) =>
            run(
                "INSERT INTO periods(member,starts,ends,price_fen,allowance) VALUES(?,?,?,?,?)",
                id,
                time,
                ends,
                price,
                allowance,
            ),
        held: (period, now, except) =>
            get(
                "SELECT COALESCE(SUM(reserved),0) AS n FROM debits WHERE period=? AND state='pending' AND lease_until>? AND request<>?",
                period,
                now,
                except,
            ).n,
        totals(period, now) {
            return {
                tokens: get(
                    `SELECT SUM(input) AS input,SUM(cached) AS cached,SUM(written) AS written,
        SUM(write30m) AS write30m,SUM(write12h) AS write12h,SUM(output) AS output,SUM(reasoning) AS reasoning,
        COUNT(*) AS requests,COUNT(written) AS reported_writes FROM debits WHERE period=? AND state='settled'`,
                    period,
                ),
                image_generation: get(
                    `SELECT COALESCE(SUM(images),0) AS count, COALESCE(SUM(image_tokens),0) AS tokens,
        COALESCE(SUM(image_input),0) AS input_tokens,
        COALESCE(SUM(CASE WHEN image_source='included' THEN image_tokens ELSE 0 END),0) AS included_in_output FROM debits WHERE period=? AND state='settled'`,
                    period,
                ),
                pending_review: get(
                    "SELECT COUNT(*) AS n FROM debits WHERE period=? AND state='pending' AND lease_until<=?",
                    period,
                    now,
                ).n,
                pending: get("SELECT COUNT(*) AS n FROM debits WHERE period=? AND state='pending'", period).n,
            };
        },
        pending(name, now) {
            return db
                .prepare(
                    `SELECT d.request,d.at_ms,d.model,d.period,
        CASE WHEN d.lease_until>? THEN 'in_flight' ELSE 'review' END AS status
        FROM debits d JOIN periods p ON p.id=d.period JOIN members m ON p.member=m.id
        WHERE m.name=? AND d.state='pending' ORDER BY d.at_ms DESC LIMIT 200`,
                )
                .all(now, name);
        },
        duplicate: (period, key) => get("SELECT 1 FROM debits WHERE period=? AND image_key=?", period, key),
        reserve(request, period, model, at, imageKey, reserve, until) {
            run(
                "INSERT INTO debits(request,period,model,at_ms,state,image_key,reserved,lease_until) VALUES(?,?,?,?,'pending',?,?,?)",
                request,
                period,
                model,
                at,
                imageKey,
                reserve,
                until,
            );
        },
        refresh(request, until, now) {
            return (
                run(
                    "UPDATE debits SET lease_until=? WHERE request=? AND state='pending' AND reserved>0 AND lease_until>?",
                    until,
                    request,
                    now,
                ).changes === 1
            );
        },

        debit: (request) => get("SELECT * FROM debits WHERE request=?", request),
        release: (request) => run("UPDATE debits SET reserved=0,lease_until=0 WHERE request=?", request),
        balance: (period) => get("SELECT allowance,used FROM periods WHERE id=?", period),
        settle(request, period, usage, measured, charged, state) {
            run("UPDATE periods SET used=used+? WHERE id=?", charged, period);
            run(
                "UPDATE debits SET reserved=0,lease_until=0,input=?,cached=?,output=?,written=?,write30m=?,write12h=?,reasoning=?,images=?,image_tokens=?,image_input=?,image_source=?,measured=?,charged=?,state=? WHERE request=?",
                usage?.input ?? null,
                usage?.cached ?? null,
                usage?.output ?? null,
                usage?.written ?? null,
                usage?.write30m ?? null,
                usage?.write12h ?? null,
                usage?.reasoning ?? null,
                usage?.images ?? null,
                usage?.imageTokens ?? null,
                usage?.imageInput ?? null,
                usage?.imageSource ?? null,
                measured,
                charged,
                state,
                request,
            );
        },
        close: () => db.close(),
    };
}
function pathToFileURLForDb(path) {
    return path instanceof URL ? path : pathToFileURL(path);
}
