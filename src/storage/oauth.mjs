import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { failure } from "../streaming.mjs";

const writers = new Map();
function check(path, directory = false) {
    const s = lstatSync(path);
    if (s.uid !== process.getuid() || s.mode & 0o077 || (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1)) {
        throw failure("oauth_storage_unsafe", 503);
    }
}

// The OS releases the SQLite write lock even if a process dies during rotation.
export function credentialStore(directory) {
    const file = resolve(directory, "session.sqlite");
    function open() {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        check(directory, true);
        try {
            writeFileSync(file, "", { flag: "wx", mode: 0o600 });
        } catch (e) {
            if (e.code !== "EEXIST") {
                throw e;
            }
        }
        check(file);
        const db = new DatabaseSync(file);
        try {
            db.exec(
                "PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS session (id INTEGER PRIMARY KEY CHECK(id=1), record TEXT NOT NULL)",
            );
            return db;
        } catch (e) {
            db.close();
            throw e;
        }
    }
    function read(db) {
        const row = db.prepare("SELECT record FROM session WHERE id=1").get();
        return row ? JSON.parse(row.record) : null;
    }
    async function transaction(fn) {
        const db = open();
        try {
            for (let attempt = 0; ; attempt++) {
                try {
                    db.exec("BEGIN IMMEDIATE");
                    break;
                } catch (e) {
                    if (e.errcode !== 5 || attempt >= 240) {
                        throw failure("oauth_busy", 503);
                    }
                    await wait(50);
                }
            }
            const state = read(db) ?? { host: "urn:uuid:" + randomUUID(), version: 0 };
            // Retain the UUID of hosts created before the first successful registration.
            if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(state.host)) {
                state.host = "urn:uuid:" + state.host;
            }
            const result = await fn(state);
            db.prepare("INSERT OR REPLACE INTO session VALUES (1, ?)").run(JSON.stringify(state));
            db.exec("COMMIT");
            return result;
        } finally {
            db.close();
        }
    }
    return {
        read() {
            if (!lstatSync(file, { throwIfNoEntry: false })) {
                return null;
            }
            const db = open();
            try {
                return read(db);
            } finally {
                db.close();
            }
        },
        async change(fn) {
            const next = (writers.get(file) ?? Promise.resolve()).then(() => transaction(fn));
            const done = next.catch(() => {});
            writers.set(file, done);
            try {
                return await next;
            } finally {
                if (writers.get(file) === done) {
                    writers.delete(file);
                }
            }
        },
    };
}
