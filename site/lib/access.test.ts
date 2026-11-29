import { beforeAll, describe, expect, it } from "vitest";
import { SignJWT, type JWTPayload, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from "jose";
import { AccessDenied, AccessMisconfigured, verifyAccess } from "./access";

const cfg = { teamDomain: "team.cloudflareaccess.com", aud: "aud-123", ownerEmail: "Owner@Example.com" };
let keys: JWTVerifyGetKey;
let signer: CryptoKey;
let stranger: CryptoKey;

async function token(claims: Record<string, unknown>, opts: { key?: CryptoKey; aud?: string; iss?: string; exp?: number | string } = {}) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(opts.iss ?? `https://${cfg.teamDomain}`)
    .setAudience(opts.aud ?? cfg.aud)
    .setIssuedAt(Math.floor(Date.now() / 1000) - 600)
    .setExpirationTime(opts.exp ?? "5m")
    .sign(opts.key ?? signer);
}

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  signer = pair.privateKey;
  stranger = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
  keys = createLocalJWKSet({ keys: [jwk] });
});

describe("verifyAccess", () => {
  it("returns owner tier for the owner email, case-insensitive", async () => {
    await expect(verifyAccess(await token({ email: "owner@example.com" }), cfg, keys)).resolves.toEqual({ email: "owner@example.com", tier: "owner" });
  });

  it("returns shared tier for any other verified email", async () => {
    await expect(verifyAccess(await token({ email: "friend@example.com" }), cfg, keys)).resolves.toEqual({ email: "friend@example.com", tier: "shared" });
  });

  it.each([
    ["missing token", async () => null],
    ["wrong audience", async () => token({ email: "owner@example.com" }, { aud: "other" })],
    ["wrong issuer", async () => token({ email: "owner@example.com" }, { iss: "https://evil.example" })],
    ["expired", async () => token({ email: "owner@example.com" }, { exp: Math.floor(Date.now() / 1000) - 60 })],
    ["bad signature", async () => token({ email: "owner@example.com" }, { key: stranger })],
    ["no email claim", async () => token({})],
    ["garbage", async () => "not.a.jwt"],
  ])("rejects %s", async (_label, make) => {
    await expect(verifyAccess(await make(), cfg, keys)).rejects.toBeInstanceOf(AccessDenied);
  });

  it("accepts an array aud containing the configured aud", async () => {
    const t = await new SignJWT({ email: "friend@example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://${cfg.teamDomain}`)
      .setAudience([cfg.aud, "second"])
      .setExpirationTime("5m")
      .sign(signer);
    await expect(verifyAccess(t, cfg, keys)).resolves.toEqual({ email: "friend@example.com", tier: "shared" });
  });

  it("rejects a non-string email claim", async () => {
    await expect(verifyAccess(await token({ email: 123 }), cfg, keys)).rejects.toBeInstanceOf(AccessDenied);
  });

  it("rejects a token without exp", async () => {
    const t = await new SignJWT({ email: "owner@example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://${cfg.teamDomain}`)
      .setAudience(cfg.aud)
      .sign(signer);
    await expect(verifyAccess(t, cfg, keys)).rejects.toBeInstanceOf(AccessDenied);
  });

  it("rejects an HS256 token", async () => {
    const claims: JWTPayload = { email: "owner@example.com" };
    const t = await new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", kid: "k1" })
      .setIssuer(`https://${cfg.teamDomain}`)
      .setAudience(cfg.aud)
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("0123456789abcdef0123456789abcdef"));
    await expect(verifyAccess(t, cfg, keys)).rejects.toBeInstanceOf(AccessDenied);
  });
});

describe("verifyAccess config validation", () => {
  const bad: Array<[string, Partial<Record<"teamDomain" | "aud" | "ownerEmail", string | undefined>>]> = [
    ["teamDomain undefined", { teamDomain: undefined }],
    ["teamDomain empty", { teamDomain: "" }],
    ["teamDomain with scheme", { teamDomain: "https://team.cloudflareaccess.com" }],
    ["teamDomain with space", { teamDomain: "a b" }],
    ["aud undefined", { aud: undefined }],
    ["aud empty", { aud: "" }],
    ["ownerEmail undefined", { ownerEmail: undefined }],
    ["ownerEmail empty", { ownerEmail: "  " }],
  ];

  it.each(bad)("rejects %s with AccessMisconfigured", async (_label, override) => {
    const badCfg = { ...cfg, ...override } as typeof cfg;
    const err = await verifyAccess(await token({ email: "owner@example.com" }), badCfg, keys).catch((e) => e);
    expect(err).toBeInstanceOf(AccessMisconfigured);
    expect(err).toBeInstanceOf(AccessDenied);
  });

  it("does not fail open when aud is unset and the token aud is another app", async () => {
    const badCfg = { ...cfg, aud: undefined } as unknown as typeof cfg;
    const other = await token({ email: "friend@example.com" }, { aud: "OTHER-APP" });
    await expect(verifyAccess(other, badCfg, keys)).rejects.toBeInstanceOf(AccessMisconfigured);
  });

  it("validates config even when the token is null", async () => {
    const err = await verifyAccess(null, { ...cfg, teamDomain: "a b" }).catch((e) => e);
    expect(err).toBeInstanceOf(AccessMisconfigured);
  });

  it("names the field but not the value", async () => {
    const err = await verifyAccess(null, { ...cfg, teamDomain: "https://secret.example" }).catch((e) => e);
    expect(err.message).toContain("teamDomain");
    expect(err.message).not.toContain("secret.example");
  });

  it("sets error names", () => {
    expect(new AccessDenied("x").name).toBe("AccessDenied");
    expect(new AccessMisconfigured("x").name).toBe("AccessMisconfigured");
  });
});

describe("verifyAccess email normalization", () => {
  it("does not match the owner via a non-ASCII lookalike (Kelvin sign)", async () => {
    const c = { ...cfg, ownerEmail: "kate@example.com" };
    await expect(verifyAccess(await token({ email: "Kate@example.com" }), c, keys)).resolves.toMatchObject({ tier: "shared" });
  });

  it("trims whitespace on both sides before comparing", async () => {
    const c = { ...cfg, ownerEmail: "owner@example.com\n" };
    await expect(verifyAccess(await token({ email: "OWNER@example.com " }), c, keys)).resolves.toEqual({ email: "owner@example.com", tier: "owner" });
  });

  it("matches case-insensitively in both directions", async () => {
    const lowerCfg = { ...cfg, ownerEmail: "owner@example.com" };
    await expect(verifyAccess(await token({ email: "OWNER@Example.com" }), lowerCfg, keys)).resolves.toMatchObject({ tier: "owner" });
    const upperCfg = { ...cfg, ownerEmail: "OWNER@EXAMPLE.COM" };
    await expect(verifyAccess(await token({ email: "owner@example.com" }), upperCfg, keys)).resolves.toMatchObject({ tier: "owner" });
  });
});
