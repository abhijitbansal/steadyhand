import type { ReactNode } from "react";
import type { ContactLink } from "@/lib/contact";
import type { Dossier, PublicBundle, ReplayData, StoryContent } from "@/lib/types";
import { Fit } from "./Fit";
import { Footer, Row } from "./Frame";
import { Highlights } from "./Highlights";
import { ReplaySteps } from "./ReplaySteps";
import { System } from "./System";
import { Timeline } from "./Timeline";

export interface CaseBodyProps {
  dossier: Dossier;
  intro: string;
  /** The general link's Now text. */
  now: string;
  /** The general link's replay; null on a company link. */
  replay: ReplayData | null;
  /** The system section's data; null leaves that row out (the local draft preview has none). */
  system: { token: string; story: StoryContent; counts: PublicBundle } | null;
  /** The caller builds the Documents section: the page and the draft preview pass it different props. */
  documents: ReactNode;
  /** The general link's subtitle. */
  headline?: string;
  /** The owner's name and contact links (profile/owner.yaml): the hosted page reads identity.json, the manager's preview reads `jf local-data`. */
  name: string;
  links: readonly ContactLink[];
}

// A closed row at the end of the page; the browser's own disclosure, no script.
function Fold({ testId, title, children }: { testId: string; title: string; children: ReactNode }) {
  return (
    <details className={`fold ${testId}`} data-testid={testId}>
      <summary>{title}</summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

// A server component with no data access. Order: title and intro, Why, Highlights, Fit, Documents, then the timeline and the system, both closed.
export function CaseBody({ dossier, intro, now, replay, system, documents, headline, name, links }: CaseBodyProps) {
  const company = dossier.kind === "company" ? dossier : null;
  const highlights = company?.highlights ?? [];
  const showSystem = company ? company.showSystem !== false : true;
  return (
    <>
      <header className="title">
        <h1>{company ? company.company : name}</h1>
        <p className="subtitle">{company ? company.role : headline}</p>
        {intro && <p className="intro" data-testid="intro">{intro}</p>}
      </header>
      <dl className="grid">
        <Row label={company ? "Why" : "Now"}><p>{company ? company.why : now}</p></Row>
        {highlights.length > 0 && <Row label="Highlights"><Highlights items={highlights} /></Row>}
        {company && <Row label="Fit"><Fit rows={company.fit} /></Row>}
      </dl>
      {documents}
      {showSystem && (
        <Fold testId="how" title={company ? "How this application moved" : "How an application moves"}>
          {company ? <Timeline rows={company.timeline} /> : replay && <ReplaySteps data={replay} />}
        </Fold>
      )}
      {showSystem && system && (
        <Fold testId="system-row" title={company ? "The system behind this application" : "The system"}>
          <System story={system.story} counts={system.counts} token={system.token} />
        </Fold>
      )}
      <Footer links={links} />
    </>
  );
}
