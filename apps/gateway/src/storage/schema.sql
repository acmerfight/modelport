PRAGMA busy_timeout=2500;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
      key_hash TEXT NOT NULL UNIQUE, revoked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS periods (
      id INTEGER PRIMARY KEY, member INTEGER NOT NULL REFERENCES members(id),
      starts INTEGER NOT NULL, ends INTEGER NOT NULL, price_fen INTEGER NOT NULL,
      allowance INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0,
      CHECK(used BETWEEN 0 AND allowance), UNIQUE(member,starts));
    CREATE TABLE IF NOT EXISTS debits (
      request TEXT PRIMARY KEY, period INTEGER NOT NULL REFERENCES periods(id),
      model TEXT NOT NULL, at_ms INTEGER NOT NULL, input INTEGER, cached INTEGER, output INTEGER,
      measured INTEGER, charged INTEGER, state TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS debit_period ON debits(period,state);

CREATE TABLE IF NOT EXISTS drawing_results (
    attempt TEXT PRIMARY KEY NOT NULL,
    request TEXT UNIQUE NOT NULL REFERENCES debits(request),
    expires INTEGER NOT NULL,
    payload TEXT NOT NULL CHECK(json_valid(payload))
);
CREATE INDEX IF NOT EXISTS drawing_expiry ON drawing_results(expires);
