/** Returns a normalized href only for absolute http(s) URLs; anything else (javascript:, data:, relative, malformed) is null. */
export function safeHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}
