CREATE TABLE model_selection (
  owner TEXT PRIMARY KEY REFERENCES members(name),
  model TEXT NOT NULL CHECK(length(model) BETWEEN 1 AND 101)
) STRICT;

CREATE TABLE model_efforts (
  owner TEXT NOT NULL REFERENCES members(name),
  model TEXT NOT NULL CHECK(length(model) BETWEEN 1 AND 101),
  effort TEXT NOT NULL,
  PRIMARY KEY(owner, model)
) STRICT;

INSERT INTO model_selection(owner, model)
SELECT name, json_extract(preferences,'$.model') FROM members
WHERE json_type(preferences,'$.model')='text';

INSERT INTO model_efforts(owner, model, effort)
SELECT m.name, e.key, e.value FROM members AS m, json_each(m.preferences,'$.efforts') AS e
WHERE e.type='text';

ALTER TABLE members ADD COLUMN retry_at INTEGER;
ALTER TABLE members ADD COLUMN retries INTEGER NOT NULL DEFAULT 0 CHECK(retries >= 0);
ALTER TABLE members ADD COLUMN access TEXT NOT NULL DEFAULT 'active'
  CHECK(access IN ('active','disabled','enabling','disabling'))
  CHECK((access='disabling') = (retry_at IS NOT NULL))
  CHECK(access='disabling' OR retries=0);

UPDATE members SET
  access=CASE
    WHEN access_pending=1 AND disable_retry_at IS NOT NULL THEN 'disabling'
    WHEN access_pending=1 THEN 'enabling'
    WHEN active=1 THEN 'active'
    ELSE 'disabled'
  END,
  retry_at=CASE WHEN access_pending=1 THEN disable_retry_at END,
  retries=CASE WHEN access_pending=1 AND disable_retry_at IS NOT NULL THEN disable_attempts ELSE 0 END;

-- Retired temporary credentials must never become permanent passwords.
UPDATE members SET password='',version=version+1 WHERE temporary_until IS NOT NULL;
ALTER TABLE members DROP COLUMN temporary_until;

DROP INDEX members_retry;
ALTER TABLE members DROP COLUMN preferences;
ALTER TABLE members DROP COLUMN active;
ALTER TABLE members DROP COLUMN access_pending;
ALTER TABLE members DROP COLUMN disable_retry_at;
ALTER TABLE members DROP COLUMN disable_attempts;
CREATE INDEX members_retry ON members(retry_at) WHERE retry_at IS NOT NULL;
