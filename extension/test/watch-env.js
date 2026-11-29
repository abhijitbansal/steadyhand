// Shared by the panel tests of the submission watch (panel-watch*.test.js): a panel that has run Fill and attach on the
// Acme job's form, and the small readers for its watch, its banner and the record route's calls.
import { expect, vi } from "vitest";
import { JOBS, click, json, makeEnv } from "./panel-env.js";

export const RESUME = "Jordan-Example-Resume-Acme.pdf";
export const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
export const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
export const FORM = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <label>Email <input type="email" name="email"></label>
  <div><label for="resume">Resume/CV</label><input type="file" id="resume" accept=".pdf,.doc"></div>
  <div><label for="cover">Cover Letter</label><input type="file" id="cover" accept=".pdf,.txt"></div>
  <label>Expected salary <input name="salary"></label>
  <button type="submit">Submit application</button>
</form></body>`;
export const TAILORED = { ...JOBS[0], materials: [RESUME, COVER_PDF, COVER_TXT, "cover.md", "resume.html", "fields.yaml"], link_live: true };
export const FORM_URL = "https://boards.greenhouse.io/acme/jobs/101?gh_src=abc#apply";
export const CONFIRMATION = "https://boards.greenhouse.io/acme/jobs/101/confirmation?token=abc123";
export const THIRTY_MINUTES = 30 * 60 * 1000;

export const bytes = (_body, parsed) => new Response(new TextEncoder().encode(`bytes of ${parsed.searchParams.get("name")}`), { status: 200 });

export async function filled(options = {}) {
  const jobs = { current: options.jobs ?? [options.job ?? TAILORED] };
  const env = makeEnv({
    html: FORM, jobs: jobs.current, ...options,
    handlers: { "POST /api/ext/file": bytes, "POST /api/ext/jobs": () => json({ jobs: jobs.current }), ...(options.handlers ?? {}) },
  });
  env.jobs = jobs;
  env.app = await env.mount();
  if (options.beforeFill) options.beforeFill(env);
  click(env.q("button[data-action=fill-attach]"));
  await vi.waitFor(() => expect(env.q("[data-role=attach-done]")).not.toBeNull());
  await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
  return env;
}
export const stored = (env) => env.session.data;
export const watcher = (env) => stored(env).submitWatch?.[11];
export const banner = (env) => env.q("[data-role=watch-section]");
export const recordCalls = (env) => env.callsTo("/api/ext/record");
export const looksSubmitted = async (env, url = CONFIRMATION, title) => {
  env.navigate(url, title);
  env.chrome.tabs.onUpdated.emit(11, { url }, env.tab); // the panel hears about the move as Chrome tells it
  await env.tick();
  await vi.waitFor(() => expect(banner(env)).not.toBeNull());
};
export const tap = (env) => click(env.q("button[data-action=record-watch]"));
// Long enough for a record that detection might start later (a timer of 100 ms, say) to show itself. Real timers: fake ones fight vi.waitFor.
export const SETTLE_MS = 150;
export const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

/**
 * Detection never records. A spy right after the banner appears cannot see a record that comes with the next poll, the next
 * refresh, the next storage change or a timer, so this gives each of them its turn before it asserts that the record route
 * was never called: two more polls, a panel refresh, a storage-change event, the settle time and one more poll.
 */
export async function expectNothingRecorded(env) {
  await env.tick();
  await env.tick();
  env.chrome.tabs.onUpdated.emit(11, { status: "complete" }, env.tab); // the panel refreshes
  await env.session.set({ touched: env.clock.now }).catch(() => undefined); // a storage change event
  await settle();
  await env.tick();
  expect(recordCalls(env)).toEqual([]);
}

