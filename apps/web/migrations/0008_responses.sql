ALTER TABLE turns ADD COLUMN sources TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(sources) AND length(sources)<=48000);
ALTER TABLE turns ADD COLUMN jpeg TEXT CHECK(length(jpeg)<=1200000);
