-- Text the member already read when stopping. It has no delivery receipt and is never charged.
ALTER TABLE turns ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0 CHECK(stopped IN (0,1));
