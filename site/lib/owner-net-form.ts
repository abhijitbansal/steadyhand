import { isNetworkKey } from "./ip";

const MAX_LABEL = 80;

export type OwnerNetAction = { kind: "mark"; net: string; label: string | null } | { kind: "unmark"; net: string };

// The /mc Visits form: mark a network as the owner's, or unmark one. Anything else is refused (null).
export function parseOwnerNetForm(form: FormData): OwnerNetAction | null {
  const action = form.get("action");
  const net = form.get("net");
  if (typeof net !== "string" || !isNetworkKey(net)) return null;
  if (action === "unmark") return { kind: "unmark", net };
  if (action !== "mark") return null;
  const raw = form.get("label");
  const label = typeof raw === "string" ? raw.trim().slice(0, MAX_LABEL) : "";
  return { kind: "mark", net, label: label || null };
}

// A cross-site form post carries another Origin (or none from some clients); only the site's own origin may change the list.
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && origin === new URL(request.url).origin;
}
