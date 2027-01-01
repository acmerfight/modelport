import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const migrations = new URL("../migrations/", import.meta.url);
const upgrade = "0009_member_state.sql";
const db = new DatabaseSync(":memory:");
try {
    const apply = (name: string) => db.exec(readFileSync(new URL(name, migrations), "utf8"));
    for (const name of readdirSync(migrations)
        .filter((name) => name.endsWith(".sql") && name < upgrade)
        .sort()) {
        apply(name);
    }
    const insert = db.prepare(`INSERT INTO members(name,password,cipher,digest,created,active,access_pending,
        disable_retry_at,disable_attempts,preferences) VALUES(?,'pw','encrypted',?,0,?,?,?,?,?)`);
    const fixture = JSON.stringify({ model: "a", efforts: { a: "high", b: "low" } });
    insert.run("m-1", "first", 1, 0, null, 0, fixture);
    insert.run("m-2", "second", 0, 0, null, 0, "{}");
    insert.run("m-3", "third", 0, 1, null, 0, "{}");
    insert.run("m-4", "fourth", 0, 1, 7000, 3, "{}");
    db.exec(`UPDATE members SET temporary_until=10 WHERE name='m-2';
        INSERT INTO sessions VALUES('session','m-1',1,'stamp',8000);
        INSERT INTO turns(owner,chat,seq,attempt,started,question,answer) VALUES('m-1','chat',0,'turn',100,'hello','answer');`);
    db.exec("BEGIN");
    apply(upgrade);
    db.exec(`INSERT INTO turns(owner,chat,seq,attempt,started,question,pending_session,pending_request)
        VALUES('m-1','chat',1,'working',101,'pending','session','client');`);
    apply("0010_generation_claims.sql");
    apply("0011_image_delivery.sql");
    assert.equal(
        db.prepare("SELECT image_model FROM generation_claims WHERE attempt='working'").get()?.["image_model"],
        null,
    );
    assert.equal(db.prepare("SELECT sequence FROM model_selection WHERE owner='m-1'").get()?.["sequence"], 0);
    apply("0012_delivery.sql");
    assert.equal(db.prepare("SELECT count(*) AS n FROM delivery_receipts").get()?.["n"], 0);
    db.exec(
        `UPDATE turns SET sources='[{"url":"https://example.org/a","title":"A"}]',answer='answer'||char(57856)||'cite'||char(57858)||'turn1view0'||char(57857);`,
    );
    apply("0013_citations.sql");
    assert.equal(
        db.prepare("SELECT url FROM turn_sources WHERE attempt='turn'").get()?.["url"],
        "https://example.org/a",
    );
    assert.equal(db.prepare("SELECT count(*) AS n FROM pending_citation_cleanup").get()?.["n"], 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM turn_citations").get()?.["n"], 0);
    const complete = "0014_complete_citations.sql";
    db.exec("SAVEPOINT migration_guard");
    assert.throws(() => apply(complete), { errcode: 275 });
    db.exec("ROLLBACK TO migration_guard; RELEASE migration_guard");
    assert.equal(db.prepare("SELECT count(*) AS n FROM pending_citation_cleanup").get()?.["n"], 1);
    db.exec(
        "UPDATE turns SET answer='answer' WHERE attempt='turn'; DELETE FROM pending_citation_cleanup WHERE attempt='turn'",
    );
    apply(complete);
    assert.equal(db.prepare("SELECT count(*) AS n FROM turn_sources WHERE attempt='turn'").get()?.["n"], 1);
    assert.equal(
        db
            .prepare(
                "SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('pending_citation_cleanup','citation_migration_guard')",
            )
            .get()?.["n"],
        0,
    );
    // 旧版 Worker 不写停止标记，已有回答和后续写入都应视为完整回答。
    apply("0015_stopped_turns.sql");
    assert.equal(db.prepare("SELECT stopped FROM turns WHERE attempt='turn'").get()?.["stopped"], 0);
    assert.throws(() => db.exec("UPDATE turns SET stopped=2"), { errcode: 275 });
    apply("0016_chat_titles.sql");
    assert.equal(db.prepare("SELECT count(*) AS n FROM chat_titles").get()?.["n"], 0);
    assert.throws(() => db.exec("INSERT INTO chat_titles VALUES('m-1','chat','')"), { errcode: 275 });
    apply("0017_generated_titles.sql");
    assert.equal(db.prepare("SELECT count(*) AS n FROM generated_titles").get()?.["n"], 0);
    assert.throws(() => db.exec("INSERT INTO generated_titles VALUES('m-1','chat','question','attempt','')"), {
        errcode: 275,
    });
    db.exec("COMMIT");
    assert.equal(
        db.prepare("SELECT request FROM generation_claims WHERE session='session'").get()?.["request"],
        "client",
    );
    assert.equal(db.prepare("SELECT count(*) AS n FROM turns").get()?.["n"], 1);
    assert.throws(() => db.exec("UPDATE turns SET answer=NULL"), { errcode: 1299 });
    assert.throws(() => db.exec("UPDATE generation_claims SET session=NULL"), { errcode: 1299 });

    assert.equal(db.prepare("SELECT password FROM members WHERE name='m-1'").get()?.["password"], "pw");
    assert.equal(db.prepare("SELECT password FROM members WHERE name='m-2'").get()?.["password"], "");
    assert.equal(db.prepare("SELECT version FROM members WHERE name='m-2'").get()?.["version"], 2);
    assert.deepEqual(
        db
            .prepare("SELECT access,retry_at,retries FROM members ORDER BY name")
            .all()
            .map((row) => Object.values(row)),
        [
            ["active", null, 0],
            ["disabled", null, 0],
            ["enabling", null, 0],
            ["disabling", 7000, 3],
        ],
    );
    assert.equal(db.prepare("SELECT model FROM model_selection WHERE owner='m-1'").get()?.["model"], "a");
    assert.deepEqual(
        db
            .prepare("SELECT model,effort FROM model_efforts WHERE owner='m-1' ORDER BY model")
            .all()
            .map((row) => Object.values(row)),
        [
            ["a", "high"],
            ["b", "low"],
        ],
    );
    assert.equal(
        db.prepare("SELECT answer FROM turns JOIN sessions ON owner=name WHERE token='session'").get()?.["answer"],
        "answer",
    );
    assert.throws(() => db.exec("UPDATE members SET access='active' WHERE name='m-4'"), { errcode: 275 });
    assert.throws(() => db.exec("UPDATE members SET access='disabling' WHERE name='m-1'"), { errcode: 275 });
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(db.prepare("PRAGMA integrity_check").get()?.["integrity_check"], "ok");
    console.log("Verified member upgrade, constraints, preferences, sessions and history");
} finally {
    db.close();
}
