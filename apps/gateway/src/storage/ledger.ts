import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import type { SQLInputValue, SQLOutputValue } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { GatewayError } from "../contracts/error.ts";
import type { Usage } from "../domain/pricing.ts";

function tokenRow(row: Row) {
    const sum = (key: string) => (row?.[key] === null ? null : amount(row, key));
    return {
        input: sum("input"),
        cached: sum("cached"),
        written: sum("written"),
        write30m: sum("write30m"),
        write12h: sum("write12h"),
        output: sum("output"),
        reasoning: sum("reasoning"),
        requests: amount(row, "requests"),
        reported_writes: amount(row, "reported_writes"),
    };
}

type Row = Readonly<Record<string, SQLOutputValue>> | undefined;
function amount(row: Row, key: string) {
    const n = row?.[key];
    if (typeof n !== "number") {
        throw new GatewayError("invalid_ledger_value", "Invalid ledger value");
    }
    return n;
}
function member(row: Row) {
    return row && { id: amount(row, "id"), revoked: row["revoked"] };
}
function balanceRow(row: Row) {
    return { allowance: amount(row, "allowance"), used: amount(row, "used") };
}
function period(row: Row) {
    return (
        row && {
            ...row,
            ...balanceRow(row),
            id: amount(row, "id"),
            starts: amount(row, "starts"),
            ends: amount(row, "ends"),
            price_fen: amount(row, "price_fen"),
        }
    );
}
function debitRow(row: Row) {
    if (!row) {
        return;
    }
    const model = row["model"];
    if (typeof model !== "string") {
        throw new GatewayError("invalid_debit_model", "Invalid debit model");
    }
    return { period: amount(row, "period"), model, state: row["state"] };
}
function imageRow(row: Row) {
    return {
        tokens: amount(row, "tokens"),
        input_tokens: amount(row, "input_tokens"),
        count: amount(row, "count"),
        included_in_output: amount(row, "included_in_output"),
    };
}
const count = (row: Row) => amount(row, "n");

export async function openLedger(path: string | URL) {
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
            .map((c) => c["name"]),
    );
    for (const field of [
        "written",
        "write30m",
        "write12h",
        "reasoning",
        "searches",
        "images",
        "image_tokens",
        "image_input",
    ]) {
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
    db.exec(`CREATE TABLE IF NOT EXISTS debit_reviews (
        request TEXT PRIMARY KEY NOT NULL REFERENCES debits(request),
        decision TEXT NOT NULL CHECK(decision IN ('settled','waived')), reviewed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pending_lease ON debits(lease_until) WHERE state='pending'`);
    const get = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args);
    const run = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args);
    function transaction<T>(fn: () => T) {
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
    // A separate hash namespace prevents older releases from accepting a restricted key without its policy.
    db.exec(
        "CREATE TABLE IF NOT EXISTS key_policies(member INTEGER PRIMARY KEY REFERENCES members(id), policy TEXT NOT NULL)",
    );
    db.exec(`
    CREATE TABLE IF NOT EXISTS member_emails (
        member INTEGER PRIMARY KEY REFERENCES members(id),
        email TEXT NOT NULL COLLATE NOCASE UNIQUE
    );
    CREATE TABLE IF NOT EXISTS key_expirations (
        key_hash TEXT PRIMARY KEY NOT NULL,
        member INTEGER NOT NULL REFERENCES members(id),
        ends INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS web_access (
        member INTEGER PRIMARY KEY REFERENCES member_emails(member),
        key_hash TEXT NOT NULL UNIQUE
    );`);
    // Serialize the column check with other gateway or CLI processes opening an old ledger.
    transaction(() => {
        if (!get("SELECT 1 FROM pragma_table_info('web_access') WHERE name='access_version'")) {
            db.exec("ALTER TABLE web_access ADD COLUMN access_version INTEGER NOT NULL DEFAULT 0");
        }
        if (!get("SELECT 1 FROM pragma_table_info('members') WHERE name='key_version'")) {
            db.exec("ALTER TABLE members ADD COLUMN key_version INTEGER NOT NULL DEFAULT 0");
        }
        if (!get("SELECT 1 FROM pragma_table_info('members') WHERE name='max_concurrency'")) {
            db.exec(
                "ALTER TABLE members ADD COLUMN max_concurrency INTEGER CHECK(max_concurrency IS NULL OR (typeof(max_concurrency)='integer' AND max_concurrency BETWEEN 1 AND 6))",
            );
        }
    });
    function latest(id: number) {
        return period(get("SELECT * FROM periods WHERE member=? ORDER BY starts DESC LIMIT 1", id));
    }

    return {
        transaction,
        latest,
        concurrency(id: number) {
            const row = get("SELECT max_concurrency FROM members WHERE id=?", id);
            return row?.["max_concurrency"] === null ? undefined : amount(row, "max_concurrency");
        },
        setConcurrency: (id: number, limit: number) =>
            run("UPDATE members SET max_concurrency=? WHERE id=?", limit, id),
        setAllowance: (period: number, allowance: number) =>
            run("UPDATE periods SET allowance=? WHERE id=?", allowance, period),
        findMember: (name: string) => member(get("SELECT id,revoked FROM members WHERE name=?", name)),
        active: (id: number) => get("SELECT id FROM members WHERE id=? AND revoked=0", id),
        insertMember: (name: string, keyHash: string, scoped: boolean) =>
            Number(
                run("INSERT INTO members(name,key_hash) VALUES(?,?)", name, scoped ? "scoped:" + keyHash : keyHash)
                    .lastInsertRowid,
            ),
        assign: (id: number, email: string) => run("INSERT INTO member_emails(member,email) VALUES(?,?)", id, email),
        emailOwner: (email: string) =>
            member(get("SELECT id,revoked FROM members JOIN member_emails ON member=id WHERE email=?", email)),
        hasEmail: (id: number) => !!get("SELECT 1 FROM member_emails WHERE member=?", id),
        attach: (id: number, keyHash: string) =>
            run("INSERT INTO web_access(member,key_hash) VALUES(?,?)", id, keyHash),
        hasBinding: (id: number) => !!get("SELECT 1 FROM web_access WHERE member=?", id),
        pruneDrawings: (now: number) => run("DELETE FROM drawing_results WHERE expires<=?", now),
        saveDrawing(request: string, memberId: number, attempt: string, payload: string, expires: number) {
            return (
                run(
                    `INSERT INTO drawing_results(attempt,request,expires,payload)
                SELECT ?,d.request,?,? FROM debits d JOIN periods p ON p.id=d.period
                JOIN members m ON m.id=p.member WHERE d.request=? AND d.state='pending' AND m.id=? AND m.revoked=0
                ON CONFLICT DO NOTHING`,
                    attempt,
                    expires,
                    payload,
                    request,
                    memberId,
                ).changes === 1
            );
        },
        drawing(memberId: number, attempt: string, now: number) {
            const row = get(
                `SELECT r.payload FROM drawing_results r JOIN debits d ON r.request=d.request
                JOIN periods p ON p.id=d.period JOIN members m ON m.id=p.member
                WHERE r.attempt=? AND r.expires>? AND m.id=? AND m.revoked=0 AND d.state!='rejected'`,
                attempt,
                now,
                memberId,
            );
            const payload = row?.["payload"];
            return typeof payload === "string" ? payload : undefined;
        },
        webOwner: (keyHash: string) =>
            member(
                get("SELECT id,revoked FROM members JOIN web_access ON member=id WHERE web_access.key_hash=?", keyHash),
            ),
        disable(id: number, disabled: boolean, version: number) {
            if (
                !run("UPDATE web_access SET access_version=? WHERE member=? AND access_version<?", version, id, version)
                    .changes
            ) {
                // A lost acknowledgement can be retried only for the same, still-effective suspension.
                return (
                    disabled &&
                    !!get(
                        "SELECT 1 FROM web_access JOIN members ON id=member WHERE member=? AND access_version=? AND revoked=1",
                        id,
                        version,
                    )
                );
            }
            run("UPDATE members SET revoked=? WHERE id=?", Number(disabled), id);
            return true;
        },
        expire(id: number, at: number) {
            run(
                `INSERT INTO key_expirations(key_hash,member,ends)
                SELECT key_hash,id,? FROM members WHERE id=? AND length(key_hash)>=64
                ON CONFLICT(key_hash) DO UPDATE SET ends=min(ends,excluded.ends)`,
                at,
                id,
            );
        },
        keyVersion: (id: number) => amount(get("SELECT key_version FROM members WHERE id=?", id), "key_version"),
        personal: (id: number, keyHash: string) =>
            run(
                "UPDATE members SET key_version=key_version+1,key_hash=CASE WHEN key_hash LIKE 'scoped:%' THEN 'scoped:' ELSE '' END || ? WHERE id=?",
                keyHash,
                id,
            ),
        hasPersonal: (id: number, now: number) =>
            !!get(
                `SELECT 1 FROM members m LEFT JOIN key_expirations k ON k.key_hash=m.key_hash
                WHERE m.id=? AND m.revoked=0 AND length(m.key_hash)>=64
                AND (k.ends>? OR (k.ends IS NULL AND instr(m.key_hash,'trial:')=0))`,
                id,
                now,
            ),
        byKey: (key: string, web: boolean, now: number) =>
            member(
                web
                    ? get(
                          "SELECT id,revoked FROM members JOIN web_access ON member=id WHERE web_access.key_hash=? AND revoked=0",
                          key,
                      )
                    : get(
                          `SELECT id,revoked FROM members m LEFT JOIN key_expirations k ON k.key_hash=m.key_hash
                WHERE m.revoked=0 AND ((m.key_hash IN (?,?) AND (k.ends IS NULL OR k.ends>?))
                OR (m.key_hash IN (?,?) AND k.ends>?))`,
                          key,
                          "scoped:" + key,
                          now,
                          "trial:" + key,
                          "scoped:trial:" + key,
                          now,
                      ),
            )?.id ?? null,
        savePolicy: (id: number, policy: string) =>
            run("INSERT INTO key_policies(member,policy) VALUES(?,?)", id, policy),
        policy(id: number) {
            const row = get(
                "SELECT p.policy FROM members m LEFT JOIN key_policies p ON m.id=p.member WHERE m.id=? AND m.key_hash LIKE 'scoped:%'",
                id,
            );
            if (!row) {
                return;
            }
            const raw = row["policy"];
            if (typeof raw !== "string") {
                throw new GatewayError("missing_policy", "Missing key policy");
            }
            const value: unknown = JSON.parse(raw);
            return value;
        },
        startPeriod: (id: number, time: number, ends: number, price: number, allowance: number) =>
            run(
                "INSERT INTO periods(member,starts,ends,price_fen,allowance) VALUES(?,?,?,?,?)",
                id,
                time,
                ends,
                price,
                allowance,
            ),
        held: (period: number, now: number, except: string) =>
            count(
                get(
                    "SELECT COALESCE(SUM(reserved),0) AS n FROM debits WHERE period=? AND state='pending' AND lease_until>? AND request<>?",
                    period,
                    now,
                    except,
                ),
            ),
        totals(period: number, now: number) {
            const settled = get(
                `SELECT SUM(input) AS input,SUM(cached) AS cached,SUM(written) AS written,
                SUM(write30m) AS write30m,SUM(write12h) AS write12h,SUM(output) AS output,SUM(reasoning) AS reasoning,
                COUNT(*) AS requests,COUNT(written) AS reported_writes,COALESCE(SUM(searches),0) AS searches,
                COALESCE(SUM(images),0) AS count, COALESCE(SUM(image_tokens),0) AS tokens,
                COALESCE(SUM(image_input),0) AS input_tokens,
                COALESCE(SUM(CASE WHEN image_source='included' THEN image_tokens ELSE 0 END),0) AS included_in_output
                FROM debits WHERE period=? AND state='settled'`,
                period,
            );
            const pending = get(
                `SELECT COUNT(*) AS n,COUNT(*) FILTER(WHERE lease_until<=?) AS review
                FROM debits WHERE period=? AND state='pending'`,
                now,
                period,
            );
            return {
                tokens: tokenRow(settled),
                web_search: { count: amount(settled, "searches") },
                image_generation: imageRow(settled),
                pending_review: amount(pending, "review"),
                pending: count(pending),
            };
        },
        reviewCount: (now: number) =>
            count(get("SELECT COUNT(*) AS n FROM debits WHERE state='pending' AND lease_until<=?", now)),
        reviewable(name: string, request: string, now: number) {
            return debitRow(
                get(
                    `SELECT d.period,d.model,d.state FROM debits d
                JOIN periods p ON p.id=d.period JOIN members m ON m.id=p.member
                WHERE d.request=? AND m.name=? AND d.state='pending' AND d.lease_until<=?`,
                    request,
                    name,
                    now,
                ),
            );
        },
        recordReview(request: string, decision: "settled" | "waived", now: number) {
            run("INSERT INTO debit_reviews(request,decision,reviewed_at) VALUES(?,?,?)", request, decision, now);
        },
        pending(name: string | undefined, now: number) {
            if (name === undefined) {
                return db
                    .prepare(
                        `SELECT m.name,d.request,d.at_ms,d.model,d.period,'review' AS status
                    FROM debits d JOIN periods p ON p.id=d.period JOIN members m ON p.member=m.id
                    WHERE d.state='pending' AND d.lease_until<=? ORDER BY d.at_ms,d.request LIMIT 200`,
                    )
                    .all(now);
            }
            return db
                .prepare(
                    `SELECT d.request,d.at_ms,d.model,d.period,
        CASE WHEN d.lease_until>? THEN 'in_flight' ELSE 'review' END AS status
        FROM debits d JOIN periods p ON p.id=d.period JOIN members m ON p.member=m.id
        WHERE m.name=? AND d.state='pending' ORDER BY d.at_ms DESC LIMIT 200`,
                )
                .all(now, name);
        },
        duplicate: (period: number, key: string) =>
            get("SELECT 1 FROM debits WHERE period=? AND image_key=?", period, key),
        reserve(
            request: string,
            period: number,
            model: string,
            at: number,
            imageKey: string | null,
            reserve: number,
            until: number,
        ) {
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
        refresh(request: string, until: number, now: number) {
            return (
                run(
                    "UPDATE debits SET lease_until=? WHERE request=? AND state='pending' AND reserved>0 AND lease_until>?",
                    until,
                    request,
                    now,
                ).changes === 1
            );
        },

        debit: (request: string) => debitRow(get("SELECT * FROM debits WHERE request=?", request)),
        release: (request: string) => run("UPDATE debits SET reserved=0,lease_until=0 WHERE request=?", request),
        balance: (period: number) => balanceRow(get("SELECT allowance,used FROM periods WHERE id=?", period)),
        settle(
            request: string,
            period: number,
            usage: Usage | null | undefined,
            measured: number,
            charged: number,
            state: "settled" | "rejected" | "waived",
        ) {
            const result = run(
                "UPDATE debits SET reserved=0,lease_until=0,input=?,cached=?,output=?,written=?,write30m=?,write12h=?,reasoning=?,searches=?,images=?,image_tokens=?,image_input=?,image_source=?,measured=?,charged=?,state=? WHERE request=? AND period=? AND state='pending'",
                usage?.input ?? null,
                usage?.cached ?? null,
                usage?.output ?? null,
                usage?.written ?? null,
                usage?.write30m ?? null,
                usage?.write12h ?? null,
                usage?.reasoning ?? null,
                usage?.searches ?? null,
                usage?.images ?? null,
                usage?.imageTokens ?? null,
                usage?.imageInput ?? null,
                usage?.imageSource ?? null,
                measured,
                charged,
                state,
                request,
                period,
            );
            if (result.changes !== 1) {
                throw new GatewayError("debit_conflict", "Debit is no longer pending in this period");
            }
            run("UPDATE periods SET used=used+? WHERE id=?", charged, period);
        },
        close: () => db.close(),
    };
}
function pathToFileURLForDb(path: string | URL) {
    return path instanceof URL ? path : pathToFileURL(path);
}
