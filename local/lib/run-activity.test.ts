import { describe, expect, it } from "vitest";
import {
  ACTIVE_POLL_MS, IDLE_POLL_MS, MAX_DISMISSED, NO_COST, QUIET_AFTER_S, elapsedText, entryTitle, groupEntries, keepSteps, lightRun, linkRunEnded, outcomeText, readDismissed, resultHref,
  sectionTitle, costText, statusFor, totalCost, quietSeconds, writeDismissed, IDLE_RUN, isDismissedEntry, durationText, clockText, foundLinks, linkRunNote } from "@local/lib/run-activity";
import type { RunStatus } from "@local/lib/runner";

const T0 = Date.parse("2026-11-27T10:00:00.000Z");
const iso = (secondsAfter: number) => new Date(T0 + secondsAfter * 1000).toISOString();

const run = (over: Partial<RunStatus>): RunStatus => ({ ...IDLE_RUN, run_id: "a".repeat(16), entry_id: "a".repeat(16), ...over });
const search = (over: Partial<RunStatus> = {}) => run({ state: "done", kind: "find-jobs", find_mode: "alerts", job: "2026-11-27-find-aaaa", started_at: iso(0), run_id: "1".repeat(16), entry_id: "1".repeat(16), cost_usd: 1.2, ...over });
const scoring = (over: Partial<RunStatus> = {}) => run({ state: "done", kind: "find-jobs", find_mode: "score", job: "2026-11-27-find-aaaa", started_at: iso(100), run_id: "2".repeat(16), entry_id: "1".repeat(16), cost_usd: 0.5, ...over });
const links = (over: Partial<RunStatus> = {}) => run({ state: "running", kind: "find-jobs", find_mode: "links", job: "2026-11-27-find-aaaa", started_at: iso(200), run_id: "3".repeat(16), entry_id: "1".repeat(16), cost_usd: null, ...over });
const tailor = (over: Partial<RunStatus> = {}) => run({ state: "running", kind: "tailor", job: "2026-11-20-acme-vp", target: "Acme · VP Engineering", started_at: iso(10), run_id: "4".repeat(16), entry_id: "4".repeat(16), ...over });

describe("groupEntries", () => {
  it("groups a search, its scoring run and its link run into one entry of three sections, oldest first", () => {
    const entries = groupEntries([links(), scoring(), search()]);
    expect(entries).toHaveLength(1);
    expect(entries[0].entry_id).toBe("1".repeat(16));
    expect(entries[0].sections.map((s) => s.find_mode)).toEqual(["alerts", "score", "links"]);
    expect(entries[0].state).toBe("running");
  });

  it("an entry is queued when only queued runs are in it, ended when every section ended, running when any runs", () => {
    expect(groupEntries([tailor({ state: "queued", queue_position: 1, started_at: null })])[0].state).toBe("queued");
    expect(groupEntries([search(), scoring()])[0].state).toBe("ended");
    expect(groupEntries([search({ state: "failed" }), scoring({ state: "running" })])[0].state).toBe("running");
  });

  it("lists running entries first (newest first), then queued ones in queue order, then ended ones (newest first)", () => {
    const ended = tailor({ state: "done", run_id: "5".repeat(16), entry_id: "5".repeat(16), started_at: iso(5) });
    const olderEnded = tailor({ state: "done", run_id: "6".repeat(16), entry_id: "6".repeat(16), started_at: iso(1) });
    const q2 = tailor({ state: "queued", queue_position: 2, started_at: null, run_id: "7".repeat(16), entry_id: "7".repeat(16) });
    const q1 = tailor({ state: "queued", queue_position: 1, started_at: null, run_id: "8".repeat(16), entry_id: "8".repeat(16) });
    const olderRunning = tailor({ run_id: "9".repeat(16), entry_id: "9".repeat(16), started_at: iso(2) });
    const newerRunning = tailor({ run_id: "b".repeat(16), entry_id: "b".repeat(16), started_at: iso(30) });
    const order = groupEntries([olderEnded, q2, olderRunning, ended, q1, newerRunning]).map((e) => e.entry_id[0]);
    expect(order).toEqual(["b", "9", "8", "7", "5", "6"]);
  });

  it("skips an idle status and one with no entry id", () => {
    expect(groupEntries([IDLE_RUN, run({ state: "running", kind: "tailor", entry_id: null })])).toEqual([]);
  });
});

describe("the weight of a status answer", () => {
  const steps = (count: number) => Array.from({ length: count }, (_, n) => ({ at: n, kind: "tool" as const, label: `step ${n}` }));

  it("lightRun cuts an ended run to its last 20 steps and counts the rest, and leaves a running or short one whole", () => {
    const ended = lightRun(run({ state: "done", steps: steps(50), steps_dropped: 5 }));
    expect(ended.steps).toHaveLength(20);
    expect(ended.steps[0].label).toBe("step 30");
    expect(ended.steps_dropped).toBe(35);
    const live = run({ state: "running", steps: steps(50) });
    expect(lightRun(live)).toBe(live);
    const short = run({ state: "done", steps: steps(20) });
    expect(lightRun(short)).toBe(short);
    expect(lightRun(run({ state: "failed", steps: steps(25) })).steps).toHaveLength(20);
  });

  it("keepSteps joins the steps already shown with the ones that came after, by their count from the start", () => {
    const had = run({ run_id: "a".repeat(16), state: "running", steps: steps(30), steps_dropped: 10 }); // 40 in all
    const next = run({ run_id: "a".repeat(16), state: "done", steps: steps(42).slice(-20), steps_dropped: 22 }); // 42 in all
    const joined = keepSteps(had, next);
    expect(joined.steps.map((s) => s.label)).toEqual([...had.steps.map((s) => s.label), "step 40", "step 41"]);
    expect(joined.steps_dropped).toBe(10);
    expect(keepSteps(had, run({ run_id: "a".repeat(16), state: "done", steps: steps(42).slice(-20), steps_dropped: 22 })).steps).toHaveLength(32);
  });

  it("keepSteps takes the answer as it is when there is nothing to keep, the run is running, or the answer does not reach back to the steps it had", () => {
    const id = "b".repeat(16);
    const next = run({ run_id: id, state: "done", steps: steps(20), steps_dropped: 80 });
    expect(keepSteps(undefined, next)).toBe(next);
    expect(keepSteps(run({ run_id: "c".repeat(16), steps: steps(30) }), next)).toBe(next); // another run
    const live = run({ run_id: id, state: "running", steps: steps(5) });
    expect(keepSteps(run({ run_id: id, steps: steps(30) }), live)).toBe(live);
    expect(keepSteps(run({ run_id: id, state: "running", steps: steps(30), steps_dropped: 0 }), next)).toBe(next); // 100 steps came after the 30 it had: the join cannot be made
  });
});

describe("titles", () => {
  it("names the entry by its first section's kind and target", () => {
    expect(entryTitle(groupEntries([tailor()])[0])).toBe("Generate documents: Acme · VP Engineering");
    expect(entryTitle(groupEntries([search(), scoring()])[0])).toBe("Find jobs: LinkedIn job alerts");
    expect(entryTitle(groupEntries([run({ state: "done", kind: "check-email", target: "Acme · VP", job: "x" })])[0])).toBe("Check email: Acme · VP");
    expect(entryTitle(groupEntries([run({ state: "done", kind: "doctor" })])[0])).toBe("Doctor check");
    expect(entryTitle(groupEntries([run({ state: "done", kind: "find-jobs", find_mode: "link", target: "Acme · VP" })])[0])).toBe("Find application link: Acme · VP");
    expect(entryTitle(groupEntries([run({ state: "done", kind: "find-jobs", find_mode: "links" })])[0])).toBe("Looking up company links"); // a links section heads an entry once the search was evicted
  });

  it("names a section Search, Scoring, Application links, or by the kind", () => {
    expect(sectionTitle(search())).toBe("Search");
    expect(sectionTitle(search({ find_mode: "free" }))).toBe("Search");
    expect(sectionTitle(scoring())).toBe("Scoring");
    expect(sectionTitle(links())).toBe("Application links");
    expect(sectionTitle(tailor())).toBe("Generate documents");
    expect(sectionTitle(run({ kind: "check-email", state: "done" }))).toBe("Check email");
    expect(sectionTitle(run({ kind: "doctor", state: "done" }))).toBe("Doctor check");
  });
});

describe("cost", () => {
  it("costText is two decimals, and the no-result text for an ended run with no cost", () => {
    expect(costText(run({ state: "done", cost_usd: 0.357 }))).toBe("$0.36");
    expect(costText(run({ state: "done", cost_usd: 0 }))).toBe("$0.00");
    expect(costText(run({ state: "cancelled", cost_usd: null }))).toBe(NO_COST);
    expect(NO_COST).toBe("cost not reported (run stopped early)");
    expect(costText(run({ state: "failed", cost_usd: null }))).toBe(NO_COST);
  });

  it("costText is empty for a run that is still going or waiting", () => {
    expect(costText(run({ state: "running", cost_usd: null }))).toBe("");
    expect(costText(run({ state: "queued", cost_usd: null }))).toBe("");
  });

  it("totalCost adds the known costs and skips the unknown", () => {
    const entries = groupEntries([search({ cost_usd: 1.2 }), scoring({ cost_usd: 0.5 }), links({ cost_usd: null }), tailor({ state: "cancelled", cost_usd: null, run_id: "c".repeat(16), entry_id: "c".repeat(16) }), tailor({ state: "done", cost_usd: 0.36, run_id: "d".repeat(16), entry_id: "d".repeat(16) })]);
    expect(totalCost(entries)).toBeCloseTo(2.06, 5);
    expect(totalCost([])).toBe(0);
  });
});

describe("heartbeat", () => {
  it("quietSeconds is null at 30 s and 31 at 31 s, and null for a run that ended", () => {
    const running = tailor({ last_event_at: iso(0) });
    expect(QUIET_AFTER_S).toBe(30);
    expect(quietSeconds(running, T0 + 30_000)).toBeNull();
    expect(quietSeconds(running, T0 + 31_000)).toBe(31);
    expect(quietSeconds(tailor({ state: "done", last_event_at: iso(0) }), T0 + 90_000)).toBeNull();
  });

  it("with no line yet it counts from the start of the run, and is null with no start at all", () => {
    expect(quietSeconds(tailor({ last_event_at: null, started_at: iso(0) }), T0 + 45_000)).toBe(45);
    expect(quietSeconds(tailor({ last_event_at: null, started_at: null }), T0 + 45_000)).toBeNull();
    expect(quietSeconds(tailor({ last_event_at: "not a time" }), T0 + 45_000)).toBeNull();
  });

  it("elapsedText is minutes and zero-padded seconds, hours when needed, and never negative", () => {
    expect(elapsedText(iso(0), T0 + 25_000)).toBe("0:25");
    expect(elapsedText(iso(0), T0 + (12 * 60 + 4) * 1000)).toBe("12:04");
    expect(elapsedText(iso(0), T0 + (62 * 60 + 5) * 1000)).toBe("1:02:05");
    expect(elapsedText(iso(30), T0)).toBe("0:00");
    expect(elapsedText(null, T0)).toBe("0:00");
    expect(elapsedText("nonsense", T0)).toBe("0:00");
  });

  it("durationText is the span from the start to the last line, and null when either is missing", () => {
    expect(durationText(run({ state: "done", started_at: iso(0), last_event_at: iso(192) }))).toBe("3:12");
    expect(durationText(run({ state: "done", started_at: iso(0), last_event_at: null }))).toBeNull();
    expect(durationText(run({ state: "done", started_at: null, last_event_at: iso(5) }))).toBeNull();
    expect(durationText(run({ state: "done", started_at: iso(50), last_event_at: iso(5) }))).toBe("0:00");
  });

  it("clockText formats whole seconds the same way, for a step's time", () => {
    expect(clockText(0)).toBe("0:00");
    expect(clockText(75)).toBe("1:15");
    expect(clockText(3725)).toBe("1:02:05");
    expect(clockText(-4)).toBe("0:00");
  });

  it("the poll intervals are one second while a run is going and ten when idle", () => {
    expect(ACTIVE_POLL_MS).toBe(1_000);
    expect(IDLE_POLL_MS).toBe(10_000);
  });
});

describe("resultHref", () => {
  it("points at the job's documents, the job page, /find or /doctor", () => {
    expect(resultHref(tailor({ state: "done" }))).toBe("/jobs/2026-11-20-acme-vp#documents");
    expect(resultHref(run({ kind: "check-email", state: "done", job: "2026-11-20-acme-vp" }))).toBe("/jobs/2026-11-20-acme-vp");
    expect(resultHref(search())).toBe("/find");
    expect(resultHref(scoring())).toBe("/find");
    expect(resultHref(links())).toBe("/find");
    expect(resultHref(run({ kind: "doctor", state: "done" }))).toBe("/doctor");
  });

  it("has no link where it cannot name the place: a single-job link run carries a run id, not a job id", () => {
    expect(resultHref(run({ kind: "find-jobs", find_mode: "link", state: "done", job: "2026-11-27-find-aaaa" }))).toBeNull();
    expect(resultHref(tailor({ job: null }))).toBeNull();
  });
});

describe("outcomeText", () => {
  it("is empty while a run goes, and says waiting for a queued one", () => {
    expect(outcomeText(tailor())).toBe("");
    expect(outcomeText(tailor({ state: "queued" }))).toBe("Waiting in the queue.");
  });

  it("gives one fixed sentence per kind for a good run", () => {
    expect(outcomeText(tailor({ state: "done", outcome: "ok" }))).toBe("Drafted. Review the documents on the job page, then approve.");
    expect(outcomeText(tailor({ state: "done", outcome: "unknown" }))).toBe("Finished without a result that could be read. Check the files.");
    expect(outcomeText(run({ kind: "check-email", state: "done", outcome: "ok" }))).toBe("Mail check finished. What it found is on the job page.");
    expect(outcomeText(run({ kind: "doctor", state: "done", outcome: "ok" }))).toBe("Claude and Gmail answered.");
    expect(outcomeText(run({ kind: "doctor", state: "done", outcome: "unknown" }))).toBe("The check ran, but the answer was not what it expects.");
  });

  it("counts a search's, scoring run's and link lookup's results from jf's own numbers", () => {
    const summary = { candidates: 12, skipped: 3, gmail_unavailable: false, notes: ["never shown here"] };
    expect(outcomeText(search({ find: summary }))).toBe("Found 12 new results, 3 skipped.");
    expect(outcomeText(search({ find: { ...summary, candidates: 1, skipped: 0 } }))).toBe("Found 1 new result, 0 skipped.");
    expect(outcomeText(search({ find: null }))).toBe("Search finished.");
    expect(outcomeText(scoring({ find: summary }))).toBe("Scored 12 results.");
    expect(outcomeText(links({ state: "done", find: { ...summary, candidates: 4 } }))).toBe("Suggested 4 application links. Confirm each on its job page.");
    expect(outcomeText(links({ state: "done", find: { ...summary, candidates: 0 } }))).toBe("No application links found.");
    expect(outcomeText(search({ find: summary }))).not.toContain("never shown");
  });

  it("a finished single-job link run does not claim a result the status cannot show", () => {
    const text = outcomeText(run({ kind: "find-jobs", find_mode: "link", state: "done", outcome: "ok", find: { candidates: 0, skipped: 0, gmail_unavailable: false, notes: [] } }));
    expect(text).toBe("Finished. A link it found waits on the job page for you to confirm.");
    expect(text).not.toBe("No link found.");
  });

  it("uses the fixed words of the error for a failed run, and a fixed sentence for a cancelled one", () => {
    expect(outcomeText(tailor({ state: "failed", error: "timeout" }))).toBe("Claude took longer than 20 minutes and was stopped.");
    expect(outcomeText(tailor({ state: "failed", error: null }))).toBe("The run did not finish.");
    expect(outcomeText(run({ kind: "doctor", state: "failed", error: "timeout" }))).toBe("Claude took longer than 3 minutes and was stopped.");
    expect(outcomeText(tailor({ state: "cancelled" }))).toBe("Cancelled. Nothing was published.");
    expect(outcomeText(search({ state: "cancelled" }))).toBe("Cancelled. Anything already stored stays in the list.");
    expect(outcomeText(run({ kind: "check-email", state: "cancelled" }))).toBe("Cancelled.");
  });
});

describe("statusFor", () => {
  it("with a job: that job's active run, else its newest finished run, else idle; with none: the first of the list", () => {
    const a = tailor({ job: "job-a", run_id: "a".repeat(16), entry_id: "a".repeat(16) });
    const b = tailor({ job: "job-b", run_id: "b".repeat(16), entry_id: "b".repeat(16), state: "done" });
    const b2 = tailor({ job: "job-b", run_id: "c".repeat(16), entry_id: "c".repeat(16), state: "failed" });
    const runs = [a, b, b2];
    expect(statusFor(runs, "job-a")).toBe(a);
    expect(statusFor(runs, "job-b")).toBe(b);
    expect(statusFor(runs, "job-z")).toBe(IDLE_RUN);
    expect(statusFor(runs, undefined)).toBe(a);
    expect(statusFor([], undefined)).toBe(IDLE_RUN);
  });

  it("prefers an active run of the job over a finished one that comes first", () => {
    const finished = tailor({ job: "job-a", state: "done", run_id: "a".repeat(16), entry_id: "a".repeat(16) });
    const active = tailor({ job: "job-a", state: "running", run_id: "b".repeat(16), entry_id: "b".repeat(16) });
    expect(statusFor([finished, active], "job-a")).toBe(active);
  });
});

describe("linkRunEnded", () => {
  it("is true once the run with that id is in the list and no longer running or queued", () => {
    const id = "e".repeat(16);
    expect(linkRunEnded([links({ run_id: id })], id)).toBe(false);
    expect(linkRunEnded([links({ run_id: id, state: "queued" })], id)).toBe(false);
    expect(linkRunEnded([links({ run_id: id, state: "done" })], id)).toBe(true);
    expect(linkRunEnded([], id)).toBe(false);
    expect(linkRunEnded([links({ run_id: id, state: "done" })], null)).toBe(false);
  });
});

describe("the dismissed store", () => {
  const store = (initial: string | null = null) => {
    const data = new Map<string, string>(initial === null ? [] : [["jf-run-dismissed", initial]]);
    return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), data };
  };
  const broken = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
  };

  it("readDismissed and writeDismissed survive a storage that throws", () => {
    expect(readDismissed(broken)).toEqual([]);
    expect(() => writeDismissed(["a"], broken)).not.toThrow();
  });

  it("round-trips ids, keeps the newest fifty, and reads nothing from a value that is not a list of strings", () => {
    const s = store();
    const ids = Array.from({ length: 60 }, (_, i) => `id${i}`);
    writeDismissed(ids, s);
    const back = readDismissed(s);
    expect(back).toHaveLength(MAX_DISMISSED);
    expect(MAX_DISMISSED).toBe(50);
    expect(back[back.length - 1]).toBe("id59");
    expect(back[0]).toBe("id10");
    expect(readDismissed(store("{not json"))).toEqual([]);
    expect(readDismissed(store('{"a":1}'))).toEqual([]);
    expect(readDismissed(store('["a",5,"b"]'))).toEqual(["a", "b"]);
    expect(readDismissed(store(null))).toEqual([]);
  });

  it("an entry is dismissed only when it has ended and every one of its runs is on the list", () => {
    const ended = groupEntries([search(), scoring()])[0];
    const both = new Set(["1".repeat(16), "2".repeat(16)]);
    expect(isDismissedEntry(ended, both)).toBe(true);
    expect(isDismissedEntry(ended, new Set(["1".repeat(16)]))).toBe(false);
    const running = groupEntries([search(), scoring({ state: "running" })])[0];
    expect(isDismissedEntry(running, both)).toBe(false);
  });
});

describe("foundLinks", () => {
  const job = (id: string, over: Record<string, unknown> = {}) => ({ id, apply_url: null, apply_url_source: null, apply_url_suggested: null, urls: [] as string[], ...over });
  const POSTING = "https://www.linkedin.com/jobs/view/1/";

  it("keeps a suggestion that waits, a saved link from any source, and the LinkedIn posting; a job with none of them is left out", () => {
    expect(foundLinks([
      job("waiting", { apply_url_suggested: "https://a.test/1", urls: [POSTING] }),
      job("confirmed", { apply_url: "https://a.test/2", apply_url_source: "search" }),
      job("typed", { apply_url: "https://a.test/3", apply_url_source: "owner", apply_url_suggested: "https://a.test/old" }),
      job("linkedin", { urls: ["https://boards.example.test/x", POSTING] }),
      job("none", { urls: ["https://boards.example.test/x"] }),
    ])).toEqual({
      waiting: { suggested: "https://a.test/1", saved: null, posting: POSTING },
      confirmed: { suggested: null, saved: "https://a.test/2", posting: null },
      typed: { suggested: null, saved: "https://a.test/3", posting: null },
      linkedin: { suggested: null, saved: null, posting: POSTING },
    });
  });
});

describe("foundLinks and a withheld link", () => {
  it("marks a job whose link the export left out, and keeps it listed", () => {
    expect(foundLinks([{ id: "w", apply_url: null, apply_url_suggested: null, urls: [], links_withheld: true }])).toEqual({ w: { suggested: null, saved: null, posting: null, withheld: true } });
  });
});

describe("linkRunNote", () => {
  const JOB = "2026-10-26-globex-vp";
  const END = "2026-11-29T04:00:00.000Z";
  const AFTER = Date.parse(END) + 5_000;
  const run = (over: Partial<RunStatus> = {}): RunStatus => ({ ...IDLE_RUN, kind: "find-jobs", find_mode: "link", link_job: JOB, state: "done", run_id: "a".repeat(16), started_at: "2026-11-29T03:59:00.000Z", last_event_at: END, ...over });

  it("says nothing for a job with no link run of its own", () => {
    expect(linkRunNote([], JOB, false, AFTER)).toBeNull();
    expect(linkRunNote([run({ link_job: "other" }), run({ find_mode: "alerts" })], JOB, false, AFTER)).toBeNull();
  });

  it("looking while one runs; a miss once the page was read after it ended and holds no suggestion", () => {
    expect(linkRunNote([run({ state: "running" })], JOB, false, AFTER)).toEqual({ state: "looking" });
    expect(linkRunNote([run()], JOB, false, AFTER)).toEqual({ state: "miss" });
    expect(linkRunNote([run()], JOB, true, AFTER)).toBeNull();
  });

  it("claims no miss from a page read before the run ended: its suggestion may not be on it yet", () => {
    expect(linkRunNote([run()], JOB, false, Date.parse(END) - 1_000)).toEqual({ state: "reading" });
  });

  it("the newest run decides; a failed one says why, a cancelled one says nothing", () => {
    const older = run({ run_id: "b".repeat(16), started_at: "2026-11-29T03:00:00.000Z" });
    expect(linkRunNote([older, run({ state: "failed", error: "budget" })], JOB, false, AFTER)).toEqual({ state: "failed", text: outcomeText(run({ state: "failed", error: "budget" })) });
    expect(linkRunNote([older, run({ state: "cancelled" })], JOB, false, AFTER)).toBeNull();
  });
});

describe("a queued draft refused at its turn", () => {
  it("reads as the refusal a direct start would have shown", () => {
    const failed: RunStatus = { ...IDLE_RUN, kind: "tailor", state: "failed", error: "could-not-start" };
    expect(outcomeText({ ...failed, refusal: "This job has no posting text." })).toBe("This job has no posting text.");
    expect(outcomeText(failed)).toBe("Claude could not be started.");
  });
});
