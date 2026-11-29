import { execSync } from "node:child_process";
import { TOKENS, pdfKey } from "./keys";

export default function globalSetup() {
  execSync("npx wrangler d1 migrations apply jf-site --local", { stdio: "inherit" });
  execSync("npx wrangler d1 execute jf-site --local --file e2e/seed.sql", { stdio: "inherit" });
  // Local R2 shares .wrangler/state with the preview server. Every seeded link gets the fixture PDF, the revoked one included,
  // so the revoked-PDF 404 is decided by the link check, not by a missing object.
  for (const token of TOKENS) {
    execSync(`npx wrangler r2 object put jf-site-docs/${pdfKey(token)} --file e2e/fixtures/resume.pdf --local`, { stdio: "inherit" });
  }
}
