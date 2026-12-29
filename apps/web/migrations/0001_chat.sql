CREATE TABLE members(
  name TEXT PRIMARY KEY NOT NULL,
  password TEXT NOT NULL,
  cipher TEXT NOT NULL,
  digest TEXT UNIQUE NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1,
  created INTEGER NOT NULL
) STRICT;
CREATE TABLE sessions(
  token TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  stamp TEXT NOT NULL,
  expires INTEGER NOT NULL
) STRICT;
CREATE INDEX session_expiry ON sessions(expires);
CREATE TABLE attempts(
  scope TEXT PRIMARY KEY NOT NULL,
  until_ms INTEGER NOT NULL,
  count INTEGER NOT NULL
) STRICT;
CREATE TABLE turns(
  owner TEXT NOT NULL REFERENCES members(name),
  chat TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK(seq >= 0),
  attempt TEXT NOT NULL UNIQUE,
  started INTEGER NOT NULL,
  question TEXT NOT NULL,
  answer TEXT,
  PRIMARY KEY(owner,chat,seq)
) STRICT;
CREATE INDEX by_owner ON turns(owner,started DESC);
