import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Tier } from "./types";

export const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";

export interface AccessConfig {
  teamDomain: string;
  aud: string;
  ownerEmail: string;
}

export class AccessDenied extends Error {
  override name = "AccessDenied";
}

// Bad deployment config. Still an AccessDenied so callers answer 403, never fail open.
export class AccessMisconfigured extends AccessDenied {
  override name = "AccessMisconfigured";
}

const HOST_PATTERN = /^[a-z0-9.-]+$/i;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

function isNonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

// jose skips the audience check when aud is undefined, so config is validated first.
function assertConfig(cfg: AccessConfig): void {
  const invalid = (field: string) => new AccessMisconfigured(`Access config missing or invalid: ${field}`);
  if (!isNonEmpty(cfg.teamDomain) || !HOST_PATTERN.test(cfg.teamDomain.trim())) throw invalid("teamDomain");
  if (!isNonEmpty(cfg.aud)) throw invalid("aud");
  if (!isNonEmpty(cfg.ownerEmail)) throw invalid("ownerEmail");
}

// ASCII-only lowercasing: toLowerCase() folds look-alikes such as the Kelvin sign into "k".
function normalizeEmail(email: string): string {
  return email.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
}

const remoteKeys = new Map<string, JWTVerifyGetKey>();

function keysFor(teamDomain: string): JWTVerifyGetKey {
  let keys = remoteKeys.get(teamDomain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
    remoteKeys.set(teamDomain, keys);
  }
  return keys;
}

// The verified JWT is the only identity source; the plain email header is never trusted.
export async function verifyAccess(
  token: string | null,
  cfg: AccessConfig,
  keys?: JWTVerifyGetKey,
): Promise<{ email: string; tier: Tier }> {
  assertConfig(cfg);
  if (!token) throw new AccessDenied("missing Access token");
  const getKey = keys ?? keysFor(cfg.teamDomain.trim());
  let email: unknown;
  try {
    const { payload } = await jwtVerify(token, getKey, {
      issuer: `https://${cfg.teamDomain.trim()}`,
      audience: cfg.aud.trim(),
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    });
    email = payload.email;
  } catch (error) {
    throw new AccessDenied(`invalid Access token: ${(error as Error).message}`);
  }
  if (typeof email !== "string" || !email) throw new AccessDenied("Access token has no email");
  const normalized = normalizeEmail(email);
  const isOwner = PRINTABLE_ASCII.test(normalized) && normalized === normalizeEmail(cfg.ownerEmail);
  return { email: normalized, tier: isOwner ? "owner" : "shared" };
}
