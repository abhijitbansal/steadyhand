-- A company link can leave out the job-search system sections (case.yaml `show_system: false`). Every other link keeps them.
ALTER TABLE dossiers ADD COLUMN show_system INTEGER NOT NULL DEFAULT 1;
