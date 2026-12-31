CREATE TABLE turn_sources (
    attempt TEXT NOT NULL REFERENCES turns(attempt) ON DELETE CASCADE,
    slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 31),
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    PRIMARY KEY(attempt,slot),
    UNIQUE(attempt,url)
) STRICT;

CREATE TABLE turn_citations (
    attempt TEXT NOT NULL,
    source INTEGER NOT NULL CHECK(source BETWEEN 0 AND 15),
    start INTEGER NOT NULL CHECK(start>=0),
    end INTEGER NOT NULL CHECK(end>=start AND end<=200000),
    PRIMARY KEY(attempt,start,end,source),
    FOREIGN KEY(attempt,source) REFERENCES turn_sources(attempt,slot) ON DELETE CASCADE
) STRICT;

-- Historical links have no trustworthy text offsets. Preserve them as references.
INSERT INTO turn_sources(attempt,slot,url,title)
SELECT t.attempt,s.key,json_extract(s.value,'$.url'),json_extract(s.value,'$.title')
FROM turns t,json_each(t.sources) s;
ALTER TABLE turns DROP COLUMN sources;

-- Only opaque attempt identifiers enter the queue. Content stays in D1 and the Worker.
CREATE TABLE pending_citation_cleanup (
    attempt TEXT PRIMARY KEY NOT NULL REFERENCES turns(attempt) ON DELETE CASCADE
) STRICT;
INSERT INTO pending_citation_cleanup(attempt)
SELECT attempt FROM turns WHERE instr(answer,char(57856)||'cite')>0;
