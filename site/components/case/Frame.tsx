import chrome from "@/content/chrome.json";
import type { ContactLink } from "@/lib/contact";
import { ThemeToggle } from "./ThemeToggle";

// The name and the links come from the caller (profile/owner.yaml): the hosted page reads identity.json, the manager's preview
// reads `jf local-data`.
export function TopBar({ name, right }: { name: string; right: string }) {
  return (
    <header className="bar" data-testid="bar">
      <span>{name}</span>
      <span className="for">{right}</span>
      <ThemeToggle />
    </header>
  );
}

// Website and contact details, right under the top bar on every case page.
export function ContactBanner({ name, links }: { name: string; links: readonly ContactLink[] }) {
  return (
    <nav className="contact" data-testid="contact" aria-label={`Contact ${name}`}>
      <span className="contact-label">Get in touch</span>
      {links.map((link) => (
        <a key={link.href} href={link.href}>{link.label}</a>
      ))}
    </nav>
  );
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function Footer({ links }: { links: readonly ContactLink[] }) {
  return (
    <footer className="footer" data-testid="footer">
      {links.map((link) => (
        <a key={link.href} href={link.href}>{link.label}</a>
      ))}
      <p className="built" data-testid="site-footer">{chrome.footer}</p>
    </footer>
  );
}
