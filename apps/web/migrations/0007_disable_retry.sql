ALTER TABLE members ADD COLUMN disable_retry_at INTEGER;
ALTER TABLE members ADD COLUMN disable_attempts INTEGER NOT NULL DEFAULT 0 CHECK(disable_attempts>=0);
CREATE INDEX members_retry ON members(disable_retry_at) WHERE disable_retry_at IS NOT NULL;
