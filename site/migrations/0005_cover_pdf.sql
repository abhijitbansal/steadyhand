-- A company link may also serve its cover letter as a PDF; the column holds that R2 key (sha256 of the token and ":cover"), or NULL when none.
ALTER TABLE dossiers ADD COLUMN cover_pdf_key TEXT;
