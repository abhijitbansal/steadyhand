import type { SearchScope } from "@local/lib/types";

type Company = SearchScope["companies"][number];

/** The companies in file order, under their tier; a company with no tier comes last. */
function byTier(companies: readonly Company[]): [string, Company[]][] {
  const groups = new Map<string, Company[]>();
  const tiers = [...new Set(companies.map((company) => company.tier))].sort((a, b) => (a ?? Infinity) - (b ?? Infinity));
  for (const tier of tiers) groups.set(tier === null ? "No tier" : `Tier ${tier}`, companies.filter((company) => company.tier === tier));
  return [...groups];
}

/** What every search looks for: the comp-free criteria and the companies watched. Read only; the files themselves are where to change it. */
export function SearchScopeView({ scope }: { scope: SearchScope }) {
  const { criteria, companies, unreadable } = scope;
  if (criteria.length === 0 && companies.length === 0 && !unreadable) return <p className="empty">No search criteria or companies are set up yet.</p>;
  return (
    <div className="lm-scope-find" data-testid="search-scope">
      {unreadable && <p role="alert" data-tone="warn">The search criteria or the company list could not be read.</p>}
      {criteria.length > 0 && (
        <dl className="lm-scope-criteria">
          {criteria.map((section, index) => (
            <div key={index}>
              <dt>{section.heading}</dt>
              {section.lines.map((line, lineIndex) => <dd key={lineIndex}>{line}</dd>)}
            </div>
          ))}
        </dl>
      )}
      {companies.length > 0 && (
        <details className="lm-more lm-scope-companies">
          <summary>{`Companies watched (${companies.length})`}</summary>
          {byTier(companies).map(([label, rows]) => (
            <section key={label} aria-label={label}>
              <h3>{`${label} (${rows.length})`}</h3>
              <ul role="list">
                {rows.map((company, index) => (
                  <li key={index} title={company.why ?? undefined}>
                    {company.name}{!company.board && <span className="muted"> no board</span>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </details>
      )}
    </div>
  );
}
