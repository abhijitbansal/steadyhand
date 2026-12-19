import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXTENSION_ID } from "../lib/extension-id";

const here = path.dirname(fileURLToPath(import.meta.url));

export const REPO = path.resolve(here, "..", "..");
export const AUTH_STATE = path.join(here, ".auth", "state.json");
export const SCRATCH = path.join(REPO, ".scratch");

/** At least 24 characters, as `jf local --ui-token` expects. */
export const UI_TOKEN = "e2e-ui-token-4d7c1b9a0f2e6358";
export const PORT = 4828;
export const EMPTY_PORT = 4829;
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const EMPTY_ORIGIN = `http://127.0.0.1:${EMPTY_PORT}`;

export const JOBS = {
  applied: "2026-10-08-brightline-director-platform",
  tailored: "2026-10-12-acme-ai-vp-engineering",
  scored: "2026-10-14-northwind-head-of-engineering",
} as const;
export const RESUME_PDF = "Jordan-Example-Resume-Brightline.pdf";
/** The example answer bank's comp entry; it must never appear in a page. */
export const EXAMPLE_SALARY = "100000";

/** Set by global-setup for the test workers. */
export const workspace = (): string => process.env.E2E_WORKSPACE ?? "";
export const emptyWorkspace = (): string => process.env.E2E_EMPTY_WORKSPACE ?? "";

/** Set by global-setup: the bare `origin` of each workspace (the example one is on a feature branch, the empty one on main). */
export const bareOrigin = (): string => process.env.E2E_BARE_ORIGIN ?? "";
export const emptyBareOrigin = (): string => process.env.E2E_EMPTY_BARE_ORIGIN ?? "";

/** The pinned extension id (local/lib/extension-id.ts): the servers under test trust exactly this origin. */
export const EXT_ID = EXTENSION_ID;
export const EXT_ORIGIN = `chrome-extension://${EXT_ID}`;
/** Set by global-setup: the pairing token file `jf local` creates under the e2e config dir. */
export const pairTokenFile = (): string => process.env.E2E_PAIR_TOKEN_FILE ?? "";
