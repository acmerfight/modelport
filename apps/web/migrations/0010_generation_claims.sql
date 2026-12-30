CREATE TABLE generation_claims (
  owner TEXT NOT NULL REFERENCES members(name),
  chat TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK(seq >= 0),
  attempt TEXT NOT NULL UNIQUE,
  started INTEGER NOT NULL,
  question TEXT NOT NULL,
  session TEXT NOT NULL,
  request TEXT NOT NULL,
  PRIMARY KEY(owner,chat)
) STRICT;

INSERT INTO generation_claims(owner,chat,seq,attempt,started,question,session,request)
SELECT owner,chat,seq,attempt,started,question,coalesce(pending_session,attempt),coalesce(pending_request,attempt)
FROM turns WHERE answer IS NULL;

CREATE TABLE completed_turns (
  owner TEXT NOT NULL REFERENCES members(name),
  chat TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK(seq >= 0),
  attempt TEXT NOT NULL UNIQUE,
  started INTEGER NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  model TEXT,
  attachments TEXT NOT NULL CHECK(json_valid(attachments)),
  sources TEXT NOT NULL CHECK(json_valid(sources) AND length(sources)<=48000),
  jpeg TEXT CHECK(length(jpeg)<=1200000),
  PRIMARY KEY(owner,chat,seq)
) STRICT;

INSERT INTO completed_turns(owner,chat,seq,attempt,started,question,answer,model,attachments,sources,jpeg)
SELECT owner,chat,seq,attempt,started,question,answer,model,attachments,sources,jpeg
FROM turns WHERE answer IS NOT NULL;

DROP TABLE turns;
ALTER TABLE completed_turns RENAME TO turns;
CREATE INDEX by_owner ON turns(owner,started DESC);
CREATE INDEX claims_expiry ON generation_claims(started);
