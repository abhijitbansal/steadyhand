CREATE TABLE dossiers (
  token TEXT PRIMARY KEY REFERENCES links(token),
  kind TEXT NOT NULL CHECK (kind IN ('general', 'company')),
  company TEXT, role TEXT, applied_month TEXT,
  why TEXT, fit_json TEXT, timeline_json TEXT,
  resume_json TEXT NOT NULL, cover_json TEXT,
  pdf_key TEXT NOT NULL
);
ALTER TABLE opens ADD COLUMN event TEXT NOT NULL DEFAULT 'open' CHECK (event IN ('open', 'pdf'));
