import { NextResponse, type NextRequest } from "next/server";
import { localConfig } from "@local/lib/config";
import { gatePage } from "@local/lib/page-gate";

// Exact paths only: the tab icons carry no owner data, and the image route serves them. Anything that merely starts
// with one of these (`/icon.svg.php`, `/icon.svg/x`) is a page request and goes through the gate.
const UNGATED_PATHS: ReadonlySet<string> = new Set(["/favicon.ico", "/icon.svg", "/apple-icon.png", "/_next/image"]);

// Page gate: Host check, the one-time `?t=` cookie handoff, and a cookie requirement for everything else.
// API routes authorize themselves (lib/auth.ts); this file does not replace that, so /api is excluded here.
export function proxy(request: NextRequest): Response {
  if (UNGATED_PATHS.has(request.nextUrl.pathname)) return NextResponse.next();
  try {
    return gatePage(request, localConfig()) ?? NextResponse.next();
  } catch {
    return new Response("local manager is not configured", { status: 500 });
  }
}

// The matcher excludes whole path segments only (`api/`, `_next/static/`); the exact-path skips live in proxy() above.
export const config = { matcher: ["/((?!api/|_next/static/).*)"] };
