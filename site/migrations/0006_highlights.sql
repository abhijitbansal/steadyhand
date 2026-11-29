-- A company dossier may carry the tailored resume's Highlights bullets as a JSON list of strings; NULL means no Highlights row (every row written before this migration).
ALTER TABLE dossiers ADD COLUMN highlights_json TEXT;
