import { CandidatesReview } from "@local/components/CandidatesReview";
import { FindPanel } from "@local/components/FindPanel";
import { IgnoredList } from "@local/components/IgnoredList";
import { SearchScopeView } from "@local/components/SearchScope";
import { Section } from "@local/components/Section";
import { Page } from "@local/components/Shell";
import { csrfToken } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { getData } from "@local/lib/data";
import { explain } from "@local/lib/explainers";
import { findAvailability } from "@local/lib/run-route";
import { getRunStatus } from "@local/lib/runner";

export const dynamic = "force-dynamic";

/**
 * Start a search, decide what it found, and manage the ignore list. Candidate text arrives here masked by `jf local-data` (no
 * description, no stored pay check); a decision is one request to a route that runs `jf` and echoes nothing of the candidate.
 */
export default async function FindPage() {
  const cfg = localConfig();
  const csrf = csrfToken(cfg);
  const [{ candidates, candidates_unreadable, ignored, ignored_unreadable, search_scope }, modes] = await Promise.all([getData(), findAvailability(cfg)]);
  return (
    <Page title="Find jobs" info={explain("find")} byline="Ask Claude to look for postings, then choose Add or Ignore for each result. A search adds nothing to your tracker by itself.">
      <FindPanel csrf={csrf} initialRun={getRunStatus()} modes={modes} />
      <Section id="search-scope" title="What searches look for" hint="Each result's score is judged against this." info={explain("search-scope")}>
        <SearchScopeView scope={search_scope} />
      </Section>
      <Section id="candidates" title="Results" info={explain("candidates")}>
        <CandidatesReview csrf={csrf} runs={candidates} unreadable={candidates_unreadable} scoreAvailability={modes.score} />
      </Section>
      <Section id="ignored" title="Ignored" hint="Postings and companies that later searches skip. Undo puts one back." info={explain("ignored")}>
        <IgnoredList csrf={csrf} entries={ignored} unreadable={ignored_unreadable} />
      </Section>
    </Page>
  );
}
