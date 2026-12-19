import type { ReactNode } from "react";
import "@/app/globals.css";
import "./local.css";
import { Footer } from "@/components/Footer";
import { THEME_INIT } from "@/lib/theme";
import { ReminderNotifier } from "@local/components/ReminderNotifier";
import { RunActivityPanel } from "@local/components/RunActivityPanel";
import { Nav } from "@local/components/Shell";
import { localConfig, sessionBranch } from "@local/lib/config";
import { startDoctorSchedule } from "@local/lib/doctor-schedule";
import { foundLinks, type FoundLink } from "@local/lib/run-activity";
import { dueReminders, type DueReminder } from "@local/lib/reminders";
import { loadView } from "@local/lib/view";

export const metadata = { title: "Job search — local", robots: { index: false, follow: false } };
// The branch badge reads the launcher's environment, so the shell renders per request, never at build time.
export const dynamic = "force-dynamic";

/**
 * What the shell takes from the tracker view: the reminder notice, and the run panel's CSRF value (never the UI token) and found links. All are
 * conveniences: when the tracker cannot be read, the page still renders (its own error shows) and there is no notice and no panel.
 */
async function shellView(): Promise<{ due: DueReminder[]; csrf: string; links: Record<string, FoundLink>; linksAt: number } | null> {
  try {
    const linksAt = Date.now(); // before the read: a run that ends during it may be missing from what is read
    const view = await loadView();
    return { due: dueReminders(view.data, view.today), csrf: view.csrf, links: foundLinks(view.data.jobs), linksAt };
  } catch {
    return null;
  }
}

/** The daily Doctor check's timer starts with the first page the server renders. The schedule keeps its own once-per-process count, so every render may call this. */
function scheduleDoctor(): void {
  try {
    startDoctorSchedule(localConfig());
  } catch {
    // not started by `jf local` (no configuration): there is nothing to schedule, and each page shows its own error
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  scheduleDoctor();
  const shell = await shellView();
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
        <Nav branch={sessionBranch()} />
        {shell !== null && <RunActivityPanel csrf={shell.csrf} links={shell.links} linksAt={shell.linksAt} />}
        {shell !== null && <ReminderNotifier due={shell.due} />}
        {children}
        <Footer />
      </body>
    </html>
  );
}
