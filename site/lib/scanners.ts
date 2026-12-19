export type OpenClass = "human" | "scanner" | "unfurl";

export const TOKEN_RE = /^[A-Za-z0-9_-]{22,64}$/;

const UNFURL_UA = [/slackbot/i, /linkedinbot/i, /teams link preview/i, /skypeuripreview/i, /facebookexternalhit/i, /twitterbot/i, /discordbot/i, /^whatsapp\//i, /telegrambot/i, /iframely/i, /pinterest/i];
const SCANNER_UA = [/googleimageproxy/i, /headlesschrome/i, /bingpreview/i, /proofpoint/i, /mimecast/i, /barracuda/i, /safelinks/i, /python-requests/i, /curl\//i, /wget/i, /go-http-client/i, /bot\b/i, /crawler/i, /spider/i,
  /microsoft office/i, /ms-office/i, /python-urllib/i, /aiohttp/i, /httpx/i, /node-fetch/i, /axios\//i, /undici/i, /okhttp/i, /^java\//i, /apache-httpclient/i, /libwww/i, /scrapy/i];
// Real Cubot phones carry "CUBOT" in the UA; strip it so /bot\b/ does not flag them.
const CUBOT = /cubot/gi;
// Trade-off: corporate egress from the large cloud and mail providers is classed as scanner (a real human there is missed);
// the raw ASN is stored with every open so these can be reviewed.
// Cloud and mail-security networks that detonate links before delivery (SafeLinks and similar), by ASN.
const SCANNER_ASN = new Set([8075, 15169, 396982, 16509, 14618, 22843, 26211]);

export function classifyOpen({ ua, asn }: { ua: string | null; asn: number | null }): OpenClass {
  const agent = ua ?? "";
  if (!agent.trim()) return "scanner";
  if (UNFURL_UA.some((re) => re.test(agent))) return "unfurl";
  if (SCANNER_UA.some((re) => re.test(agent.replace(CUBOT, "")))) return "scanner";
  if (asn !== null && SCANNER_ASN.has(asn)) return "scanner";
  return "human";
}
