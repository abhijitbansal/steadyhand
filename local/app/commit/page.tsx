import { CommitPanel } from "@local/components/CommitPanel";
import { Page } from "@local/components/Shell";
import { csrfToken } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { pageToday } from "@local/lib/dates";
import { explain } from "@local/lib/explainers";
import { loadGitStatus } from "@local/lib/git-route";

export const dynamic = "force-dynamic";

/** File names only: the page never reads, shows or diffs what is in a file. */
export default async function CommitPage() {
  const outcome = await loadGitStatus(true);
  return (
    <Page title="Commit and push" info={explain("commit")} byline="Tick the files to save to this branch. Files outside the tracker are listed and left alone.">
      <CommitPanel
        csrf={csrfToken(localConfig())}
        today={pageToday()}
        initial={outcome.ok ? outcome.status : null}
        initialError={outcome.ok ? null : outcome.error}
      />
    </Page>
  );
}
