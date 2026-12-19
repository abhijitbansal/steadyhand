import { Page } from "@local/components/Shell";
import { QueueCard } from "@local/components/QueueCard";
import { ScoredList } from "@local/components/ScoredList";
import { csrfToken } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { getData } from "@local/lib/data";
import { explain } from "@local/lib/explainers";
import { availability } from "@local/lib/runner";

export const dynamic = "force-dynamic";

const QUEUE_STATUSES = new Set(["tailored", "pursue"]);

export default async function QueuePage() {
  const readAt = Date.now(); // before the read, so a link search that ended during it is not called a miss
  const { jobs, enums } = await getData();
  const cfg = localConfig();
  // One look for the page: whether a link search could start (the LinkedIn-only cards offer it).
  const findLink = { csrf: csrfToken(cfg), availability: await availability("find-jobs", cfg, undefined, { mode: "link" }), readAt };
  const queue = jobs.filter((j) => QUEUE_STATUSES.has(j.status)).sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  return (
    <Page title="Queue" info={explain("queue")} eyebrow={`${queue.length} ${queue.length === 1 ? "job" : "jobs"}`} byline="Jobs you are pursuing or have tailored, ready for an application.">
      {queue.length === 0 ? (
        <p className="empty">Nothing is waiting to be applied to.</p>
      ) : (
        <ScoredList className="cards lm-queue" rows={queue.map((job) => ({ id: job.id, score: job.score, node: <QueueCard key={job.id} job={job} enums={enums} findLink={findLink} /> }))} />
      )}
    </Page>
  );
}
