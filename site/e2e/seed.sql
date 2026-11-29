DELETE FROM opens;
DELETE FROM dossiers;
DELETE FROM links;
INSERT INTO links (token, alias, intro, revoked) VALUES ('e2eValidToken_aaaaaaaaaaa', 'E2E Co', 'E2E intro: why this matters for your team.', NULL);
INSERT INTO links (token, alias, intro, revoked) VALUES ('e2eGeneralToken_ddddddddd', 'LinkedIn profile', '', NULL);
INSERT INTO links (token, alias, intro, revoked) VALUES ('e2eRevokedToken_bbbbbbbbb', 'Old Co', 'Old intro.', '2026-10-01');
INSERT INTO dossiers (token, kind, company, role, applied_month, why, fit_json, timeline_json, resume_json, cover_json, pdf_key, highlights_json) VALUES (
  'e2eValidToken_aaaaaaaaaaa', 'company', 'E2E Co', 'Director of Platform Engineering', 'Oct 2026',
  'E2E why: the role is the external version of the team being built now.',
  '[{"need":"Lead a platform team from a small core","evidence":"Built one from zero to 27"},{"need":"Ship tools instead of buying them","evidence":"Replaced purchased software with team-built tools"},{"need":"Put AI tooling in front of many engineers","evidence":"Harness used by 500+ people"}]',
  '[{"text":"Found on a public job board","date":"2026-10-01"},{"text":"Scored against the rubric: pursue","date":null},{"text":"Drafted from the fact sheet, 3 traced claims","date":null},{"text":"Guard and second reviewer passed","date":null},{"text":"Reviewed and submitted by Jordan","date":"2026-10-03"}]',
  '[{"t":"h","level":1,"text":"Jordan Example"},{"t":"p","text":"fixture@example.com · jordan.example.com · linkedin.com/in/jordan-example"},{"t":"p","text":"Director of Software Engineering. Built a team from zero to 27."},{"t":"h","level":2,"text":"Experience"},{"t":"h","level":3,"text":"E2E-shaped platform work — Director"},{"t":"li","text":"Built the team from zero to 27, then the org grew to 175+."},{"t":"li","text":"Replaced purchased software with team-built tools."}]',
  '[{"t":"p","text":"Dear E2E Co team,"},{"t":"p","text":"I build teams from zero. This is the e2e cover letter."},{"t":"p","text":"Thank you for your time, Jordan Example"}]',
  'e91d95419ed20927baae92a4424bb991c6d33a466d4272b0253595789f2ef09d',
  '["Built a platform team from zero to 27 (Acme)","Put AI tooling in front of 500+ engineers (Acme, Globex)"]');
INSERT INTO dossiers (token, kind, applied_month, resume_json, pdf_key) VALUES (
  'e2eGeneralToken_ddddddddd', 'general', 'Oct 2026',
  '[{"t":"h","level":1,"text":"Jordan Example"},{"t":"p","text":"fixture@example.com · jordan.example.com"},{"t":"h","level":2,"text":"Experience"},{"t":"li","text":"Built the team from zero to 27."}]',
  '0c31e68b6fd06e2afeba812661f9b1015319834fe62cbdf6101e1055b2173971');
INSERT INTO links (token, alias, intro, revoked) VALUES ('e2eFocusedToken_eeeeeeeee', 'Focused Co', 'A recruiter reached out to me about this role.', NULL);
INSERT INTO dossiers (token, kind, company, role, applied_month, why, fit_json, timeline_json, resume_json, cover_json, pdf_key, show_system) VALUES (
  'e2eFocusedToken_eeeeeeeee', 'company', 'Focused Co', 'Director of Reliability', 'Nov 2026', 'Focused why text.',
  '[{"need":"Lead managers","evidence":"8 managers report to me"}]',
  '[{"text":"Found on a public job board","date":"2026-11-01"}]',
  '[{"t":"h","level":1,"text":"Jordan Example"},{"t":"li","text":"Built the team."}]',
  '[{"t":"p","text":"Dear Focused Co team,"}]',
  'f0c5ed', 0);
INSERT INTO dossiers (token, kind, applied_month, resume_json, pdf_key) VALUES (
  'e2eRevokedToken_bbbbbbbbb', 'general', 'Oct 2026', '[]',
  '6c0212913cd6ec76f2034cc7eae448671e27bc72608bd60fbfbaa3702d014f11');
