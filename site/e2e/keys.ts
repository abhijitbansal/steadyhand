import { createHash } from "node:crypto";

export const COMPANY_TOKEN = "e2eValidToken_aaaaaaaaaaa";
export const GENERAL_TOKEN = "e2eGeneralToken_ddddddddd";
export const REVOKED_TOKEN = "e2eRevokedToken_bbbbbbbbb";
export const FOCUSED_TOKEN = "e2eFocusedToken_eeeeeeeee";
export const TOKENS = [COMPANY_TOKEN, GENERAL_TOKEN, REVOKED_TOKEN, FOCUSED_TOKEN];

// Must equal jobfinder.links.pdf_key: sha256 of the UTF-8 token, hex.
export function pdfKey(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
