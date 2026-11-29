import type { ReactNode } from "react";
import type { Explainer } from "@/lib/explainers";
import { InfoButton } from "./InfoButton";

/** One titled section of the page: a heading with an optional count, an info button and a one-line hint, then its content. */
export function Block({ id, title, count, hint, testId, info, children }: { id: string; title: string; count?: number; hint?: string; testId?: string; info?: Explainer; children: ReactNode }) {
  return (
    <section className="block" aria-labelledby={`${id}-h`} data-testid={testId}>
      <header className="block-head">
        <h2 id={`${id}-h`}>
          {title}
          {count !== undefined && <span className="count">{count}</span>}
        </h2>
        {info && <InfoButton info={info} />}
        {hint && <p className="hint">{hint}</p>}
      </header>
      {children}
    </section>
  );
}

/** A section that starts closed: only the title, the count and a one-line hint show until it is opened. Native <details>, so it works without script. */
export function Fold({ id, title, count, hint, testId, info, children }: { id: string; title: string; count: number; hint: string; testId?: string; info?: Explainer; children: ReactNode }) {
  return (
    <details className="block fold" data-testid={testId}>
      <summary>
        <span className="fold-title">
          <h2 id={`${id}-h`}>
            {title}
            <span className="count">{count}</span>
          </h2>
          {info && <InfoButton info={info} />}
        </span>
        <span className="hint">{hint}</span>
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}
