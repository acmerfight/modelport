-- The 0013 Worker must finish any pending work before this migration can commit.
CREATE TABLE citation_migration_guard (
    remaining INTEGER NOT NULL CHECK(remaining=0)
) STRICT;
INSERT INTO citation_migration_guard(remaining)
SELECT count(*) FROM pending_citation_cleanup;
DROP TABLE citation_migration_guard;
DROP TABLE pending_citation_cleanup;
