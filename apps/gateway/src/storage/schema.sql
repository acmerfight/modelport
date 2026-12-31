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

-- An operation remains unique after its private output is erased.
CREATE TABLE IF NOT EXISTS generation_deliveries (
    request TEXT PRIMARY KEY NOT NULL REFERENCES debits(request),
    attempt TEXT NOT NULL UNIQUE,
    payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
    confirmed_at INTEGER,
    CHECK(confirmed_at IS NULL OR payload IS NULL)
) STRICT;

CREATE INDEX IF NOT EXISTS outstanding_results ON generation_deliveries(request) WHERE payload IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS require_delivery
BEFORE UPDATE OF state ON debits
WHEN NEW.state='settled' AND EXISTS (
    SELECT 1 FROM generation_deliveries WHERE request=NEW.request AND confirmed_at IS NULL
)
BEGIN
    SELECT RAISE(ABORT,'unconfirmed_delivery');
END;
