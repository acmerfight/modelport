ALTER TABLE generation_claims RENAME COLUMN image_model TO model;
ALTER TABLE generation_claims RENAME COLUMN image_files TO files;
ALTER TABLE generation_claims ADD COLUMN mode TEXT CHECK(mode IN ('image','chat','search','auto'));
ALTER TABLE generation_claims ADD COLUMN recover_at INTEGER;
UPDATE generation_claims SET mode='image',recover_at=started WHERE model IS NOT NULL;
CREATE INDEX recovery_queue ON generation_claims(recover_at) WHERE recover_at IS NOT NULL;

CREATE TABLE delivery_receipts (
    attempt TEXT PRIMARY KEY NOT NULL,
    owner TEXT NOT NULL REFERENCES members(name),
    created INTEGER NOT NULL,
    retry_at INTEGER NOT NULL
) STRICT;
CREATE INDEX receipt_queue ON delivery_receipts(retry_at);
