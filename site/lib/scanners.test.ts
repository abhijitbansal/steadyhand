import { describe, expect, it } from "vitest";
import { TOKEN_RE, classifyOpen } from "./scanners";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

describe("classifyOpen", () => {
  it.each([
    ["Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "unfurl"],
    ["LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)", "unfurl"],
    ["Mozilla/5.0 (compatible; Microsoft Teams Link Preview)", "unfurl"],
    ["facebookexternalhit/1.1", "unfurl"],
    ["WhatsApp/2.23.20", "unfurl"],
    ["Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)", "scanner"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36", "scanner"],
    ["python-requests/2.32.3", "scanner"],
    ["curl/8.7.1", "scanner"],
    ["Mozilla/5.0 (compatible; BingPreview/1.0b)", "scanner"],
    ["Proofpoint URL Defense", "scanner"],
    ["Mimecast URL Protect", "scanner"],
    ["", "scanner"],
    ["Microsoft Office Existence Discovery", "scanner"],
    ["Microsoft Office Word 2014", "scanner"],
    ["Python-urllib/3.12", "scanner"],
    ["Python/3.12 aiohttp/3.9.5", "scanner"],
    ["python-httpx/0.27.0", "scanner"],
    ["node-fetch/1.0", "scanner"],
    ["axios/1.7.2", "scanner"],
    ["undici", "scanner"],
    ["okhttp/4.12.0", "scanner"],
    ["Java/17.0.2", "scanner"],
    ["Apache-HttpClient/4.5.14 (Java/17)", "scanner"],
    ["libwww-perl/6.72", "scanner"],
    ["Scrapy/2.11.0", "scanner"],
    ["Iframely/1.3.1 (+https://iframely.com/docs/about)", "unfurl"],
    ["Pinterestbot/1.0 (+http://www.pinterest.com/bot.html)", "unfurl"],
    ["Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36", "human"],
    ["   ", "scanner"],
  ])("%s -> %s", (ua, expected) => {
    expect(classifyOpen({ ua, asn: null })).toBe(expected);
  });

  it("treats a normal browser from a mail-security network (SafeLinks detonation) as scanner", () => {
    expect(classifyOpen({ ua: CHROME, asn: 8075 })).toBe("scanner");
  });

  it("treats a normal browser from a residential/corporate network as human", () => {
    expect(classifyOpen({ ua: CHROME, asn: 7922 })).toBe("human");
  });

  it("treats a null ua as scanner", () => {
    expect(classifyOpen({ ua: null, asn: null })).toBe("scanner");
  });

  it("treats a normal browser with unknown asn as human", () => {
    expect(classifyOpen({ ua: CHROME, asn: null })).toBe("human");
  });

  it("lets unfurl beat the ASN check", () => {
    expect(classifyOpen({ ua: "Mozilla/5.0 (compatible; Microsoft Teams Link Preview)", asn: 8075 })).toBe("unfurl");
  });

  it("does not treat a UA merely containing whatsapp mid-string as unfurl", () => {
    expect(classifyOpen({ ua: `${CHROME} whatsapp/1`, asn: null })).toBe("human");
  });
});

describe("TOKEN_RE", () => {
  it.each([22, 64])("accepts length %i", (n) => expect(TOKEN_RE.test("a".repeat(n))).toBe(true));
  it.each([21, 65])("rejects length %i", (n) => expect(TOKEN_RE.test("a".repeat(n))).toBe(false));
  it.each(["+", "/", "=", "\n"])("rejects %j in an otherwise valid token", (c) => {
    expect(TOKEN_RE.test("a".repeat(22) + c)).toBe(false);
    expect(TOKEN_RE.test("a".repeat(21) + c)).toBe(false);
  });
});
