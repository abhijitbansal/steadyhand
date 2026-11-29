"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/queue", label: "Queue" },
  { href: "/find", label: "Find jobs" },
  { href: "/contacts", label: "Contacts" },
  { href: "/bank", label: "Answer bank" },
  { href: "/doctor", label: "Doctor" },
  { href: "/pair", label: "Pair" },
  { href: "/help", label: "Help" },
] as const;

/** The page the link belongs to: a job page counts as the Dashboard, everything else matches its own path. */
export function isCurrent(href: string, pathname: string | null): boolean {
  if (pathname === null) return false;
  if (href === "/") return pathname === "/" || pathname.startsWith("/jobs/");
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Presentation only, so a test can render each page as the current one. */
export function NavLinksView({ pathname }: { pathname: string | null }) {
  return (
    <nav aria-label="Local manager">
      {NAV.map((item) => (
        <Link key={item.href} href={item.href} aria-current={isCurrent(item.href, pathname) ? "page" : undefined}>{item.label}</Link>
      ))}
    </nav>
  );
}

export function NavLinks() {
  return <NavLinksView pathname={usePathname()} />;
}
