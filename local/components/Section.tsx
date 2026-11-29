import type { ReactNode } from "react";
import { InfoButton } from "@/components/mc/InfoButton";
import type { Explainer } from "@/lib/explainers";

/** One titled section of a page: a rule above it, an h2 with its info button, then its content. */
export function Section({ id, title, hint, info, children }: { id: string; title: string; hint?: string; info?: Explainer; children: ReactNode }) {
  return (
    <section className="lm-section" aria-labelledby={`${id}-h`} data-section={id}>
      <header className="lm-section-head">
        <h2 id={`${id}-h`}>{title}</h2>
        {info && <InfoButton info={info} />}
        {hint && <p className="hint">{hint}</p>}
      </header>
      {children}
    </section>
  );
}
