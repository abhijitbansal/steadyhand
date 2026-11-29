import { toShared } from "@local/lib/data";
import type { LocalData } from "@local/lib/types";
import { groupJobs } from "@/lib/mc-groups";

/** What the browser notice reads about a due reminder. Nothing else about a job is sent to the client. */
export interface DueReminder {
  id: string;
  company: string;
  action: string | null;
  due: string;
}

/** The reminders the Needs action list shows (overdue or due today, closed and skipped jobs left out), reduced to the notice's four fields. */
export function dueReminders(data: LocalData, today: string): DueReminder[] {
  return groupJobs(toShared(data).jobs, today).needsAction.flatMap((card) =>
    card.due === null ? [] : [{ id: card.id, company: card.company, action: card.nextAction, due: card.due }],
  );
}
