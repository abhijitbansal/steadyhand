CREATE TABLE links (
  token TEXT PRIMARY KEY,
  alias TEXT NOT NULL,
  intro TEXT NOT NULL,
  revoked TEXT
);

CREATE TABLE opens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL,
  ts TEXT NOT NULL,
  ua TEXT,
  asn INTEGER,
  country TEXT,
  class TEXT NOT NULL CHECK (class IN ('human', 'scanner', 'unfurl'))
);

CREATE INDEX opens_token ON opens (token);
