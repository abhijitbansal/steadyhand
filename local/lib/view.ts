import { csrfToken } from "./auth";
import { localConfig } from "./config";
import { FOLLOW_UP_DAYS, addDays, pageToday } from "./dates";
import { getData } from "./data";
import type { ApplyUrlSource, LocalData } from "./types";

/** What a client form needs and nothing more: a client prop is serialized into the page, so never pass a whole job. */
export interface PanelJob {
  id: string;
  company: string;
  status: string;
  next_action: string | null;
  next_action_due: string | null;
  apply_url: string | null;
  /** Where apply_url came from; null when it predates the field. */
  apply_url_source: ApplyUrlSource | null;
  /** A link a search found, waiting for the owner to confirm it. Shown as text; Confirm names the job only. */
  apply_url_suggested: string | null;
}

export const panelJob = (job: PanelJob): PanelJob => ({
  id: job.id, company: job.company, status: job.status, next_action: job.next_action, next_action_due: job.next_action_due, apply_url: job.apply_url,
  apply_url_source: job.apply_url_source, apply_url_suggested: job.apply_url_suggested,
});

export interface View {
  data: LocalData;
  today: string;
  csrf: string;
  followUpDue: string;
}

/** Everything a page needs: the cached owner data, today, and the csrf value (never the ui token). */
export async function loadView(): Promise<View> {
  const [data, today] = [await getData(), pageToday()];
  return { data, today, csrf: csrfToken(localConfig()), followUpDue: addDays(today, FOLLOW_UP_DAYS) };
}
