import { beforeEach, describe, expect, it } from "vitest";
import { checkLinkLive, resetLinkLiveCache, type FetchLike } from "./link-live";

const SITE = "https://site.example";
const TOKEN = "tok-0123456789abcdefghijklmnopqrstuv";

type Reply = { status: number; type?: string } | Error;

function fakeFetch(replies: Record<string, Reply>) {
  const calls: { url: string; method: string }[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method });
    const key = url.includes("resume.pdf") ? "pdf" : "page";
    const reply = replies[key] ?? { status: 200, type: key === "pdf" ? "application/pdf" : "text/html" };
    if (reply instanceof Error) throw reply;
    return { status: reply.status, headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? reply.type ?? null : null) } };
  };
  return { impl, calls };
}

let clock = 1_000_000;
const now = () => clock;

beforeEach(() => {
  resetLinkLiveCache();
  clock = 1_000_000;
});

describe("checkLinkLive", () => {
  it("is live only when the page and the PDF both answer 200, by HEAD, with the preview flag", async () => {
    const f = fakeFetch({});
    const result = await checkLinkLive({ siteUrl: SITE, token: TOKEN }, { fetchImpl: f.impl, now });
    expect(result).toEqual({ live: true, reason: "live" });
    expect(f.calls.map((c) => c.method)).toEqual(["HEAD", "HEAD"]);
    expect(f.calls.map((c) => c.url).sort()).toEqual([`${SITE}/c/${TOKEN}/resume.pdf?preview=1`, `${SITE}/c/${TOKEN}?preview=1`]);
  });

  it("is not live when the page is 404, and says so without the token", async () => {
    const f = fakeFetch({ page: { status: 404 } });
    const result = await checkLinkLive({ siteUrl: SITE, token: TOKEN }, { fetchImpl: f.impl, now });
    expect(result.live).toBe(false);
    expect(result.reason).toContain("404");
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("is not live when only the PDF is missing", async () => {
    const result = await checkLinkLive({ siteUrl: SITE, token: TOKEN }, { fetchImpl: fakeFetch({ pdf: { status: 404 } }).impl, now });
    expect(result).toMatchObject({ live: false });
    expect(result.reason).toMatch(/pdf/i);
  });

  it("is not live when the PDF answers 200 with another content type", async () => {
    const result = await checkLinkLive({ siteUrl: SITE, token: TOKEN }, { fetchImpl: fakeFetch({ pdf: { status: 200, type: "text/html" } }).impl, now });
    expect(result.live).toBe(false);
  });

  it("treats a redirect as not live (a login or error page is not the case study)", async () => {
    const result = await checkLinkLive({ siteUrl: SITE, token: TOKEN }, { fetchImpl: fakeFetch({ page: { status: 302 } }).impl, now });
    expect(result.live).toBe(false);
  });

  it("reports an unreachable site without the error text, which could carry the URL", async () => {
    const f = fakeFetch({ page: new Error(`getaddrinfo ENOTFOUND site.example /c/${TOKEN}`) });
    const result = await checkLinkLive({ siteUrl: SITE, token: TOKEN }, { fetchImpl: f.impl, now });
    expect(result).toEqual({ live: false, reason: "could not reach the site" });
  });

  it("caches for 60 seconds and force bypasses the cache", async () => {
    const f = fakeFetch({});
    const input = { siteUrl: SITE, token: TOKEN };
    await checkLinkLive(input, { fetchImpl: f.impl, now });
    clock += 59_000;
    await checkLinkLive(input, { fetchImpl: f.impl, now });
    expect(f.calls).toHaveLength(2);
    await checkLinkLive(input, { fetchImpl: f.impl, now, force: true });
    expect(f.calls).toHaveLength(4);
    clock += 61_000;
    await checkLinkLive(input, { fetchImpl: f.impl, now });
    expect(f.calls).toHaveLength(6);
  });

  it("a forced check after a failure sees the new answer", async () => {
    const down = fakeFetch({ page: { status: 404 } });
    const input = { siteUrl: SITE, token: TOKEN };
    expect((await checkLinkLive(input, { fetchImpl: down.impl, now })).live).toBe(false);
    const up = fakeFetch({});
    expect((await checkLinkLive(input, { fetchImpl: up.impl, now })).live).toBe(false); // still cached
    expect((await checkLinkLive(input, { fetchImpl: up.impl, now, force: true })).live).toBe(true);
  });

  it("makes no request without a token or a site address", async () => {
    const f = fakeFetch({});
    expect(await checkLinkLive({ siteUrl: SITE, token: null }, { fetchImpl: f.impl, now })).toEqual({ live: false, reason: "no case-study link yet" });
    expect(await checkLinkLive({ siteUrl: null, token: TOKEN }, { fetchImpl: f.impl, now })).toEqual({ live: false, reason: "site address unknown" });
    expect(f.calls).toHaveLength(0);
  });

  it("refuses a site address that is not an https origin (plain http included)", async () => {
    const f = fakeFetch({});
    for (const siteUrl of ["javascript:alert(1)", "file:///etc/passwd", "not a url", "http://site.example", "http://127.0.0.1:8080", "ftp://site.example"]) {
      expect((await checkLinkLive({ siteUrl, token: TOKEN }, { fetchImpl: f.impl, now })).live).toBe(false);
    }
    expect(f.calls).toHaveLength(0);
  });

  it("refuses a token that is not url-safe, so it cannot change the path", async () => {
    const f = fakeFetch({});
    for (const token of ["../etc/passwd", "a b", "x?y=1", "short"]) {
      expect((await checkLinkLive({ siteUrl: SITE, token }, { fetchImpl: f.impl, now })).live).toBe(false);
    }
    expect(f.calls).toHaveLength(0);
  });

  it("shares one in-flight check between concurrent callers", async () => {
    const f = fakeFetch({});
    const input = { siteUrl: SITE, token: TOKEN };
    await Promise.all([checkLinkLive(input, { fetchImpl: f.impl, now }), checkLinkLive(input, { fetchImpl: f.impl, now })]);
    expect(f.calls).toHaveLength(2);
  });
});
