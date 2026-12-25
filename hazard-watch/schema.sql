-- Applied once to the D1 database "hazard-watch" on 25 December 2026.
CREATE TABLE findings (
  id TEXT PRIMARY KEY, first INTEGER NOT NULL, last INTEGER NOT NULL, seen INTEGER NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL,
  topic TEXT NOT NULL, title TEXT NOT NULL, severity TEXT NOT NULL, risk INTEGER, evidence TEXT NOT NULL, action TEXT NOT NULL, verdict TEXT NOT NULL
);
CREATE INDEX findings_verdict ON findings (verdict, last);
CREATE INDEX findings_last ON findings (last);
