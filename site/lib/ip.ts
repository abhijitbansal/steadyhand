// The network a visit came from, used to leave the owner's own visits out of the counts.
// IPv4: the whole address. IPv6: the /64 prefix, because devices rotate privacy addresses inside one /64.
// Returns null for a missing or malformed address, so a bad header never matches an owner network.

// Cloudflare sets this on every request to the Worker; the client cannot override it at the edge.
export const VISITOR_IP_HEADER = "cf-connecting-ip";

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEXTET_RE = /^[0-9a-f]{1,4}$/i;
const IPV6_GROUPS = 8;
const PREFIX_GROUPS = 4;
const MAPPED_PREFIX = "::ffff:";

function ipv4(text: string): string | null {
  const m = IPV4_RE.exec(text);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts.join(".") : null;
}

function ipv6Groups(text: string): string[] | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = IPV6_GROUPS - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  return groups.every((g) => HEXTET_RE.test(g)) ? groups.map((g) => parseInt(g, 16).toString(16)) : null;
}

export function networkKey(ip: string | null | undefined): string | null {
  const text = ip?.trim() ?? "";
  if (!text) return null;
  const v4 = ipv4(text);
  if (v4) return v4;
  if (text.toLowerCase().startsWith(MAPPED_PREFIX)) return ipv4(text.slice(MAPPED_PREFIX.length));
  const groups = ipv6Groups(text);
  return groups ? `${groups.slice(0, PREFIX_GROUPS).join(":")}::/64` : null;
}

const NET_V6_RE = /^(?:[0-9a-f]{1,4}:){4}:\/64$/;

// True for a value networkKey can produce: a whole IPv4 address or an IPv6 /64 prefix in its canonical form.
export function isNetworkKey(value: string): boolean {
  if (NET_V6_RE.test(value)) return networkKey(value.replace("::/64", "::1")) === value;
  return networkKey(value) === value && !value.includes(":");
}
