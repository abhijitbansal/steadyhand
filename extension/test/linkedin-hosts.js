// The hosts every LinkedIn rule is tested against: match.js (the panel), dom.js and page.js (the page scripts). One file for all the copies, in every language:
// tests/fixtures/linkedin-hosts.json (tests/test_linkedin_host.py, local/lib/apply-url.test.ts).
import { readFileSync } from "node:fs";

const fixture = JSON.parse(readFileSync(new URL("../../tests/fixtures/linkedin-hosts.json", import.meta.url), "utf8"));
export const LINKEDIN_PATTERN = fixture.pattern;
export const LINKEDIN_HOSTS = fixture.linkedin;
export const NOT_LINKEDIN_HOSTS = fixture.not_linkedin;
