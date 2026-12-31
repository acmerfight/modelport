ALTER TABLE generation_claims ADD COLUMN image_model TEXT;
ALTER TABLE generation_claims ADD COLUMN image_files TEXT CHECK(json_valid(image_files) OR image_files IS NULL);

ALTER TABLE model_selection ADD COLUMN writer TEXT;
ALTER TABLE model_selection ADD COLUMN sequence INTEGER NOT NULL DEFAULT 0 CHECK(sequence>=0);
