ALTER TABLE members ADD COLUMN preferences TEXT NOT NULL DEFAULT '{}'
  CHECK(json_valid(preferences) AND length(preferences) <= 16384);
