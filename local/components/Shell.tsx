import type { ReactNode } from "react";
import { InfoButton } from "@/components/mc/InfoButton";
import { ThemeSwitch } from "@/components/ThemeSwitch";
import type { Explainer } from "@/lib/explainers";
import { GitChip } from "@local/components/GitChip";
import { NavLinks } from "@local/components/NavLinks";

/**
 * The header on every page: the product name, the places, and where this session is. The Pair link goes to the one
 * page that may carry the pairing token (AGENTS.md); the header itself never holds a token or the pairing card.
 */
export function Nav({ branch = null }: { branch?: string | null }) {
  return (
    <>
      <a className="lm-skip" href="#main">Skip to content</a>
      <header className="lm-nav">
        <div className="lm-nav-inner">
          <a className="lm-brand" href="/">Steadyhand</a>
          <NavLinks />
          <span className="lm-badges">
            {branch && <span className="lm-branch" title={`The git branch this session works on: ${branch}`}>{branch}</span>}
            <GitChip />
            <ThemeSwitch />
            <span className="lm-local" title="This page runs on your machine only">local</span>
          </span>
        </div>
      </header>
    </>
  );
}

/** Page frame shared by the secondary pages: `main.mc` picks up the editorial theme from globals.css. */
export function Page({ title, byline, eyebrow, info, children }: { title: string; byline?: ReactNode; eyebrow?: ReactNode; info?: Explainer; children: ReactNode }) {
  return (
    <main className="mc" id="main">
      <header className="page-head">
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        {info ? (
          <div className="title-row">
            <h1>{title}</h1>
            <InfoButton info={info} />
          </div>
        ) : (
          <h1>{title}</h1>
        )}
        {byline && <p className="lede">{byline}</p>}
      </header>
      {children}
    </main>
  );
}
