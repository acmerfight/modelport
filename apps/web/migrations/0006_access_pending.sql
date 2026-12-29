ALTER TABLE members ADD COLUMN access_pending INTEGER NOT NULL DEFAULT 0 CHECK(access_pending IN (0,1));
