import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DismissedRow } from "@/lib/history";
import type { SharedJob } from "@/lib/types";
import { MissionControlView, summaryLine, type MissionControlViewProps } from "./MissionControlView";

const TODAY = "2026-10-21";

function job(id: string, over: Partial<SharedJob> = {}): SharedJob {
  return {
    id,
    company: `Company ${id}`,
    title: "Director",
    status: "applied",
    score: 80,
    score_band: "pursue",
    found: null,
    applied_on: "2026-10-19",
    next_action: "Follow up",
    next_action_due: "2026-10-26",
    ...over,
  };
}

function render(jobs: SharedJob[], tier: "owner" | "shared" = "shared", ownerSlot?: string, linksSlot?: string, cardLinks?: Record<string, string>, cardLinkOrigin?: string | null, extra: Partial<MissionControlViewProps> = {}) {
  return renderToStaticMarkup(
    <MissionControlView
      tier={tier}
      shared={{ generated_at: "2026-10-21T08:00:00Z", jobs }}
      funnel={[{ label: "Applied", value: jobs.length }]}
      bands={[]}
      byStatus={[]}
      bySource={[]}
      asOfWeek="2026-W43"
      today={TODAY}
      ownerSlot={ownerSlot ? <p>{ownerSlot}</p> : undefined}
      linksSlot={linksSlot ? <p>{linksSlot}</p> : undefined}
      cardLinks={cardLinks}
      cardLinkOrigin={cardLinkOrigin}
      {...extra}
    />,
  );
}

describe("MissionControlView", () => {
  it("orders the page: header, stats, Needs action now, In progress, Applied, Pursuing, Pipeline, then the folds", () => {
    const html = render([job("a")]);
    const at = (needle: string) => html.indexOf(needle);
    const order = ['class="page-head"', 'data-testid="kpis"', 'data-testid="needs-action"', 'data-testid="in-progress"', 'data-testid="applied-cards"', 'data-testid="pursuing"', 'data-testid="pipeline"', 'data-testid="all-jobs"', 'data-testid="charts"'];
    for (const needle of order) expect(at(needle), needle).toBeGreaterThan(-1);
    expect(order.map(at)).toEqual([...order.map(at)].sort((x, y) => x - y));
  });

  it("the stat strip counts active applications and says so; the Applied section counts status applied only", () => {
    const html = render([job("a"), job("b", { status: "interview" }), job("c", { status: "screen" })]);
    const strip = html.slice(html.indexOf('data-testid="kpis"'), html.indexOf('data-testid="needs-action"'));
    expect(strip).toContain("<strong>3</strong><span>active</span>");
    expect(strip).not.toContain("<span>applied</span>");
    const applied = html.slice(html.indexOf('data-testid="applied-cards"'), html.indexOf('data-testid="pursuing"'));
    expect(applied).toContain('<span class="count">1</span>');
  });

  it("an overdue or due-today card says it is also in Needs action now; a later one does not; a due-today chip says today", () => {
    const html = render([
      job("late", { company: "Lateco", next_action_due: "2026-10-15" }),
      job("today", { company: "Todayco", status: "interview", next_action_due: TODAY }),
      job("soon", { company: "Soonco", next_action_due: "2026-10-22" }),
    ]);
    const lower = html.slice(html.indexOf('data-testid="in-progress"'), html.indexOf('data-testid="pursuing"'));
    expect((lower.match(/data-testid="also-needs-action"/g) ?? []).length).toBe(2);
    expect(lower.indexOf("Soonco")).toBeGreaterThan(-1);
    expect(html).toContain(">due today<");
    expect(html).toContain(">due soon<");
    const needs = html.slice(html.indexOf('data-testid="needs-action"'), html.indexOf('data-testid="in-progress"'));
    expect(needs).not.toContain("also-needs-action");
  });

  it("the owner's statusLabel words every status chip on the page (Pipeline, cards, All jobs, Past); the shared view keeps the raw status", () => {
    const jobs = [
      job("p", { status: "scored", applied_on: null, next_action_due: null }),
      job("c", { status: "interview", next_action_due: null }),
      job("a", { status: "applied", next_action_due: null }),
      job("r", { status: "rejected", next_action_due: null }),
    ];
    const label = (status: string) => `Stage ${status}`;
    const owner = render(jobs, "owner", undefined, undefined, undefined, undefined, { statusLabel: label });
    for (const status of ["scored", "interview", "applied", "rejected"]) expect(owner).toContain(`>Stage ${status}<`);
    expect(owner.slice(owner.indexOf('data-testid="pipeline"'), owner.indexOf('data-testid="all-jobs"'))).toContain(">Stage scored<");
    expect(owner.slice(owner.indexOf('data-testid="past-jobs"'), owner.indexOf('data-testid="charts"'))).toContain(">Stage rejected<");
    expect(owner).not.toContain(">scored<");
    expect(owner).not.toContain(">interview<");
    const shared = render(jobs, "shared", undefined, undefined, undefined, undefined, { statusLabel: label });
    expect(shared).not.toContain("Stage ");
    expect(shared).toContain(">scored<");
  });

  it("the owner view shows how each job was found on its row and card; the shared view shows nothing even when sources are passed", () => {
    const jobs = [
      job("p", { status: "scored", applied_on: null, next_action_due: null }),
      job("a", { status: "applied", next_action_due: null }),
    ];
    const sources = { p: ["linkedin-alert", "ats"], a: ["referral"] };
    const owner = render(jobs, "owner", undefined, undefined, undefined, undefined, { sources });
    const pipeline = owner.slice(owner.indexOf('data-testid="pipeline"'), owner.indexOf('data-testid="all-jobs"'));
    expect(pipeline).toContain(">LinkedIn job alert +1<");
    const applied = owner.slice(owner.indexOf('data-testid="applied-cards"'), owner.indexOf('data-testid="pursuing"'));
    expect(applied).toContain(">Referral<");
    expect(owner.slice(owner.indexOf('data-testid="all-jobs"'), owner.indexOf('data-testid="charts"'))).toContain(">Referral<");
    const shared = render(jobs, "shared", undefined, undefined, undefined, undefined, { sources });
    for (const word of ["LinkedIn job alert", "Referral", "referral", "linkedin-alert"]) expect(shared).not.toContain(word);
    expect(render(jobs, "owner")).not.toContain("LinkedIn job alert"); // no sources passed: no chip
  });

  it("the header carries the date and a one-line summary", () => {
    const html = render([job("late", { next_action_due: "2026-10-15" }), job("b", { status: "interview" }), job("c", { status: "pursue", applied_on: null, next_action_due: null })]);
    expect(html).toContain("Wednesday 21 October 2026");
    expect(html).toContain("1 follow-up needs action now, 2 active applications, 1 pursuing, 0 in the pipeline.");
    expect(summaryLine(0, 1, 0, 0)).toBe("Nothing needs action now, 1 active application, 0 pursuing, 0 in the pipeline.");
  });

  it("Needs action now lists only what is overdue or due today", () => {
    const html = render([job("late", { company: "Lateco", next_action_due: "2026-10-15" }), job("later", { company: "Laterco", next_action_due: "2026-10-30" })]);
    const section = html.slice(html.indexOf('data-testid="needs-action"'), html.indexOf('data-testid="in-progress"'));
    expect(section).toContain("Lateco");
    expect(section).not.toContain("Laterco");
    expect(render([job("a")])).toContain("Nothing is due.");
  });

  it("In progress holds screens and interviews, Applied holds the rest", () => {
    const html = render([job("s", { company: "Screenco", status: "screen" }), job("a", { company: "Applyco", status: "applied" })]);
    const mid = html.indexOf('data-testid="applied-cards"');
    expect(html.slice(html.indexOf('data-testid="in-progress"'), mid)).toContain("Screenco");
    expect(html.slice(html.indexOf('data-testid="in-progress"'), mid)).not.toContain("Applyco");
    expect(html.slice(mid, html.indexOf('data-testid="pursuing"'))).toContain("Applyco");
  });

  it("shows Nothing applied yet for an empty list", () => {
    expect(render([])).toContain("Nothing applied yet");
  });

  it("renders Show all details only when more than 6", () => {
    const six = Array.from({ length: 6 }, (_, i) => job(`j${i}`));
    expect(render(six)).not.toContain("Show all");
    const seven = Array.from({ length: 7 }, (_, i) => job(`j${i}`));
    const html = render(seven);
    expect(html).toContain("<details");
    expect(html).toContain("Show all 7");
  });

  it("owner slot is absent for the shared tier", () => {
    expect(render([job("a")], "shared", "SECRET-OWNER-SLOT")).not.toContain("SECRET-OWNER-SLOT");
    expect(render([job("a")], "owner", "SECRET-OWNER-SLOT")).toContain("SECRET-OWNER-SLOT");
  });

  it("linksSlot renders between Pursuing and Pipeline for the owner and is absent for shared", () => {
    const owner = render([job("a")], "owner", undefined, "SECRET-LINKS-SLOT");
    expect(owner.indexOf('data-testid="pursuing"')).toBeLessThan(owner.indexOf("SECRET-LINKS-SLOT"));
    expect(owner.indexOf("SECRET-LINKS-SLOT")).toBeLessThan(owner.indexOf('data-testid="pipeline"'));
    expect(render([job("a")], "shared", undefined, "SECRET-LINKS-SLOT")).not.toContain("SECRET-LINKS-SLOT");
  });

  it("shows exactly 6 cards before the details and the remainder inside it", () => {
    const html = render(Array.from({ length: 8 }, (_, i) => job(`j${i}`)));
    const split = html.indexOf("<details");
    const cardsIn = (s: string) => (s.match(/class="job-card"/g) ?? []).length;
    expect(cardsIn(html.slice(0, split))).toBe(6);
    expect(cardsIn(html.slice(split))).toBe(2);
  });

  it("every card shows the applied date, with the follow-up state as the chip when there is one", () => {
    const html = render([
      job("late", { applied_on: "2026-10-10", next_action_due: "2026-10-17" }),
      job("soon", { applied_on: "2026-10-12", next_action_due: "2026-10-22" }),
      job("calm", { applied_on: "2026-10-19", next_action_due: "2026-10-30" }),
    ]);
    expect(html).toContain(">overdue 4d<");
    expect(html).toContain(">due soon<");
    expect(html).toContain(">applied<");
    for (const day of ["10 Oct", "12 Oct", "19 Oct"]) expect(html).toContain(`applied ${day}`);
  });

  it("a status chip shows the status only, never the applied date as its own date", () => {
    const html = render([job("i", { status: "interview", applied_on: "2026-10-19", next_action_due: null })]);
    expect(html).toContain(">interview<");
    expect(html).not.toContain("interview 19 Oct");
    expect(html).toContain("applied 19 Oct");
  });

  it("a card without an applied date omits the applied part", () => {
    const html = render([job("n", { applied_on: null })]);
    expect(html).not.toMatch(/applied \d/);
  });

  const TOKEN = "FakeCardToken_aaaaaaaaaa"; // synthetic, matches TOKEN_RE
  const LINK = `/c/${TOKEN}?preview=1`;

  it("a card with a link shows a Case-study page anchor that opens safely in a new tab", () => {
    const html = render([job("a"), job("b")], "owner", undefined, undefined, { a: LINK });
    const anchors = html.match(/<a [^>]*>Case-study page<\/a>/g) ?? [];
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toContain(`href="${LINK}"`);
    expect(anchors[0]).toContain('target="_blank"');
    expect(anchors[0]).toContain('rel="noopener noreferrer"');
  });

  it("the anchor sits on the card of its own job", () => {
    const html = render([job("a", { company: "Alpha" }), job("b", { company: "Beta" })], "owner", undefined, undefined, { b: LINK });
    const betaCard = html.slice(html.indexOf("Beta"));
    expect(betaCard).toContain(LINK);
    expect(html.slice(html.indexOf("Alpha"), html.indexOf("Beta"))).not.toContain(LINK);
  });

  it("a card without a link has no anchor", () => {
    expect(render([job("a")], "owner", undefined, undefined, {})).not.toContain("Case-study page");
    expect(render([job("a")], "owner")).not.toContain("Case-study page");
  });

  it("the shared tier never renders case-study links even when cardLinks is passed", () => {
    const html = render([job("a")], "shared", undefined, undefined, { a: LINK });
    expect(html).not.toContain("/c/");
    expect(html).not.toContain("Case-study page");
  });

  it("a cardLinks value that is not a case-study href is not rendered", () => {
    const html = render([job("a")], "owner", undefined, undefined, { a: "javascript:alert(1)" });
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("Case-study page");
  });

  it("an absolute https case-study href renders only on the configured origin", () => {
    const origin = "https://build.example.com";
    const abs = `${origin}${LINK}`;
    expect(render([job("a")], "owner", undefined, undefined, { a: abs }, origin)).toContain(`href="${abs}"`);
    const foreign = render([job("a")], "owner", undefined, undefined, { a: `https://evil.example${LINK}` }, origin);
    expect(foreign).not.toContain("evil.example");
    expect(foreign).not.toContain("Case-study page");
    const none = render([job("a")], "owner", undefined, undefined, { a: abs });
    expect(none).not.toContain("Case-study page");
  });
});

describe("Pursuing section", () => {
  const pursuingJobs = [
    job("p", { status: "pursue", company: "Pursueco", applied_on: null, next_action_due: null }),
    job("t", { status: "tailored", company: "Tailoredco", applied_on: null, next_action_due: null }),
    job("s", { status: "scored", company: "Scoredco", applied_on: null, next_action_due: null }),
  ];
  const section = (html: string) => html.slice(html.indexOf('data-testid="pursuing"'), html.indexOf('data-testid="pipeline"'));

  it("holds pursue and tailored jobs between Applied and Pipeline, with their reasons; scored stays in Pipeline", () => {
    const html = render(pursuingJobs);
    expect(section(html)).toContain("Pursueco");
    expect(section(html)).toContain("Tailoredco");
    expect(section(html)).not.toContain("Scoredco");
    expect(section(html)).toContain(">Needs documents<");
    expect(section(html)).toContain(">Docs ready, apply next<");
    expect(html.slice(html.indexOf('data-testid="pipeline"'), html.indexOf('data-testid="all-jobs"'))).toContain("Scoredco");
  });

  it("an empty Pursuing renders an empty line and zero counts", () => {
    const html = render([job("a")]);
    expect(section(html)).toContain("Nothing is being pursued yet.");
  });

  it("the owner sees Drafting documents for a job with a run; the shared tier never does, even when drafting is passed", () => {
    const drafting = new Set(["p"]);
    expect(section(render(pursuingJobs, "owner", undefined, undefined, undefined, undefined, { documents: { drafting } }))).toContain(">Drafting documents<");
    expect(render(pursuingJobs, "shared", undefined, undefined, undefined, undefined, { documents: { drafting } })).not.toContain("Drafting documents");
  });

  it("the owner sees which drafts wait for a review, ranked above the jobs that need documents; the shared tier learns nothing of drafts", () => {
    const jobs = [...pursuingJobs, job("d", { status: "pursue", company: "Draftedco", score: 1, applied_on: null, next_action_due: null })];
    const documents = { drafted: new Set(["d"]) };
    const owner = section(render(jobs, "owner", undefined, undefined, undefined, undefined, { documents }));
    expect(owner).toContain(">Draft ready, review and approve<");
    expect(owner.indexOf("Draftedco")).toBeLessThan(owner.indexOf("Pursueco"));
    const shared = section(render(jobs, "shared", undefined, undefined, undefined, undefined, { documents }));
    expect(shared).not.toContain("Draft ready");
    expect(shared.indexOf("Draftedco")).toBeGreaterThan(shared.indexOf("Pursueco"));
  });

  it("the shared tier renders no case link on a Pursuing card even when cardLinks is passed; the owner tier does", () => {
    const LINK = "/c/FakeCardToken_aaaaaaaaaa?preview=1";
    const shared = render(pursuingJobs, "shared", undefined, undefined, { t: LINK });
    expect(section(shared)).not.toContain("Case-study page");
    const owner = render(pursuingJobs, "owner", undefined, undefined, { t: LINK });
    expect(section(owner)).toContain("Case-study page");
  });
});

describe("All jobs and Past", () => {
  const many = (n: number, over: Partial<SharedJob> = {}) => Array.from({ length: n }, (_, i) => job(`m${i}`, { company: `Firm ${String(i).padStart(2, "0")}`, score: 90 - i, ...over }));
  const fold = (html: string, id: string) => {
    const start = html.indexOf(`data-testid="${id}"`);
    return html.slice(html.lastIndexOf("<details", start), html.indexOf("</details>", start));
  };

  it("both start collapsed: a native details without the open attribute, with a count and a one-line hint", () => {
    const html = render([...many(3), job("r", { status: "rejected" })]);
    for (const id of ["all-jobs", "past-jobs"]) {
      const section = fold(html, id);
      expect(section.startsWith("<details"), id).toBe(true);
      expect(section.slice(0, section.indexOf(">")), id).not.toContain("open");
      expect(section, id).toMatch(/<summary>.*<h2[^>]*>.*<span class="count">\d+<\/span>.*<span class="hint">[^<]+<\/span><\/summary>/s);
    }
    expect(fold(html, "all-jobs")).toContain('<span class="count">4</span>');
    expect(fold(html, "past-jobs")).toContain('<span class="count">1</span>');
  });

  it("Past holds closed, rejected, withdrawn and quiet jobs and is left out when there are none", () => {
    expect(render(many(2))).not.toContain('data-testid="past-jobs"');
    const html = render([job("a"), job("r", { company: "Rejectco", status: "rejected" }), job("w", { company: "Withdrawnco", status: "withdrawn" }), job("g", { company: "Quietco", status: "ghosted" }), job("d", { company: "Declinedco", status: "declined" })]);
    const past = fold(html, "past-jobs");
    for (const name of ["Rejectco", "Withdrawnco", "Quietco", "Declinedco"]) expect(past).toContain(name);
    expect(past).not.toContain("Company a");
  });

  it("a skipped job is in no list and the pipeline says how many are hidden", () => {
    const html = render([job("p", { status: "pursue", company: "Pursueco" }), job("k", { status: "skip", company: "Skipco" })]);
    expect(html).not.toContain("Skipco");
    expect(html).toContain("1 skipped job is hidden.");
  });

  it("expanding shows only the first 10 rows, with Show 10 more, Show all and a filter box", () => {
    const html = render(many(25));
    const all = fold(html, "all-jobs");
    expect((all.match(/class="row"/g) ?? []).length).toBe(10);
    expect(all).toContain("Firm 09");
    expect(all).not.toContain("Firm 10");
    expect(all).toContain("Show 10 more");
    expect(all).toContain("Show all 25");
    expect(all).toContain("Showing 10 of 25.");
    expect(all).toContain('type="search"');
    expect(all).toContain("Filter all jobs");
  });

  it("with 10 jobs or fewer there is nothing more to show; All jobs still has its filter", () => {
    const all = fold(render(many(4)), "all-jobs");
    expect(all).not.toContain("Show 10 more");
    expect(all).toContain("Showing all 4.");
    expect(all).toContain('type="search"');
  });

  it("the last page offers only what is left", () => {
    expect(fold(render(many(14)), "all-jobs")).toContain("Show 4 more");
    expect(fold(render(many(14)), "all-jobs")).not.toContain("Show all");
  });

  it("the pipeline is open, ten at a time", () => {
    const html = render(many(12, { status: "scored" }));
    const pipe = html.slice(html.indexOf('data-testid="pipeline"'), html.indexOf("</section>", html.indexOf('data-testid="pipeline"')));
    expect((pipe.match(/class="row"/g) ?? []).length).toBe(10);
    expect(pipe).toContain("Show 2 more");
  });

  it("with no jobs at all All jobs is a plain empty state, not a closed fold", () => {
    const html = render([]);
    expect(html).toContain("No jobs in the tracker yet.");
    expect(html).not.toContain("<details");
  });

  it("a row shows company, title, status, score and the next step, and never a link in the shared view", () => {
    const html = render([job("a", { status: "pursue", applied_on: null, score: 82, next_action: "Tailor", next_action_due: "2026-11-02" })]);
    const row = fold(html, "all-jobs");
    for (const text of ["Company a", "Director", ">pursue<", ">82<", "Tailor · 2 Nov"]) expect(row).toContain(text);
    expect(row).not.toContain("<a ");
  });
});

describe("job links and the stretched card link", () => {
  const withApplied = [job("a", { company: "Alpha" }), job("b", { company: "Beta" })];
  const jobHref = (id: string) => `/jobs/${id}`;

  it("with a job page, each card has exactly one stretched link to it", () => {
    const html = render(withApplied, "owner", undefined, undefined, undefined, undefined, { jobHref });
    for (const id of ["a", "b"]) {
      expect(html.split(`<a class="stretch" href="/jobs/${id}">`)).toHaveLength(2); // the Applied card
      expect(html.split(`<a class="row-company stretch" href="/jobs/${id}">`)).toHaveLength(2); // the row in All jobs
    }
    const card = html.slice(html.indexOf('<li class="job-card"'), html.indexOf("</li>", html.indexOf('<li class="job-card"')));
    expect((card.match(/<a /g) ?? []).length).toBe(1);
  });

  it("an inner case-study link is a second, separate anchor, never nested in the stretched one", () => {
    const html = render(withApplied, "owner", undefined, undefined, { a: "/c/FakeCardToken_aaaaaaaaaa?preview=1" }, undefined, { jobHref });
    const card = html.slice(html.indexOf('<li class="job-card"'), html.indexOf("</li>", html.indexOf('<li class="job-card"')));
    expect((card.match(/<a /g) ?? []).length).toBe(2);
    expect(card).not.toMatch(/<a [^>]*>[^<]*<a /);
    expect(card).toContain("Case-study page");
  });

  it("the shared tier never gets job-page links, even if the caller passes them", () => {
    const html = render(withApplied, "shared", undefined, undefined, undefined, undefined, { jobHref, renderRow: () => <p>OWNER-ROW</p> });
    expect(html).not.toContain("/jobs/");
    expect(html).not.toContain("OWNER-ROW");
  });

  it("a card without a job page has no link at all", () => {
    const html = render(withApplied);
    const card = html.slice(html.indexOf('<li class="job-card"'), html.indexOf("</li>", html.indexOf('<li class="job-card"')));
    expect(card).not.toContain("<a ");
  });

  it("a custom row replaces the default row in All jobs and Past for the owner", () => {
    const html = render([job("a"), job("r", { status: "rejected" })], "owner", undefined, undefined, undefined, undefined, { renderRow: (j) => <p>CUSTOM-{j.id}</p> });
    expect(html).toContain("CUSTOM-a");
    expect(html).toContain("CUSTOM-r");
  });

  describe("Dismissed and snoozed fold", () => {
    const rows: DismissedRow[] = [
      { id: "a", company: "Acme", kind: "dismissed", action: "follow up", reason: "heard back by phone", date: "2026-10-20", to_due: null, index: 1, undone: false, can_undo: true },
      { id: "b", company: "Birch", kind: "snoozed", action: null, reason: null, date: "2026-10-18", to_due: "2026-11-01", index: 0, undone: true, can_undo: false },
    ];
    const jobs = [job("a", { company: "Acme" }), job("b", { company: "Birch" })];

    it("renders for the owner tier only", () => {
      const owner = render(jobs, "owner", undefined, undefined, undefined, undefined, { dismissed: rows });
      expect(owner).toContain('data-testid="dismissed-list"');
      expect(owner).toContain("Dismissed and snoozed");
      const shared = render(jobs, "shared", undefined, undefined, undefined, undefined, { dismissed: rows });
      expect(shared).not.toContain("Dismissed and snoozed");
      expect(shared).not.toContain("dismissed-list");
      expect(shared).not.toContain("heard back by phone");
      const none = render(jobs, "owner");
      expect(none).not.toContain("dismissed-list");
    });

    it("sits after Pipeline and before All jobs", () => {
      const html = render(jobs, "owner", undefined, undefined, undefined, undefined, { dismissed: rows });
      const at = (needle: string) => html.indexOf(needle);
      expect(at('data-testid="pipeline"')).toBeLessThan(at('data-testid="dismissed-list"'));
      expect(at('data-testid="dismissed-list"')).toBeLessThan(at('data-testid="all-jobs"'));
    });

    it("shows company, action, reason and date, with the count", () => {
      const html = render(jobs, "owner", undefined, undefined, undefined, undefined, { dismissed: rows });
      const fold = html.slice(html.indexOf('data-testid="dismissed-list"'), html.indexOf('data-testid="all-jobs"'));
      expect(fold).toContain('<span class="count">2</span>');
      for (const text of ["Acme", "follow up", "heard back by phone", "20 Oct", "Birch", "until 1 Nov", "18 Oct"]) expect(fold, text).toContain(text);
      expect(fold).toContain('data-kind="dismissed"');
      expect(fold).toContain('data-kind="snoozed"');
      expect(fold).toContain('data-undone="true"');
    });

    it("links the company to its job page when the owner has one, and renders the per-row control", () => {
      const html = render(jobs, "owner", undefined, undefined, undefined, undefined, { dismissed: rows, jobHref, dismissedControl: (r) => <b>CTRL-{r.id}-{r.index}</b> });
      expect(html).toContain('href="/jobs/a"');
      expect(html).toContain("CTRL-a-1");
      expect(html).toContain("CTRL-b-0");
    });

    it("an empty list still renders the fold, with a plain line", () => {
      const html = render(jobs, "owner", undefined, undefined, undefined, undefined, { dismissed: [] });
      expect(html).toContain("Nothing dismissed or snoozed.");
    });

    it("hands each Needs action row to needsActionControl, for the owner only", () => {
      const overdue = [job("late", { next_action_due: "2026-10-20" }), job("later", { next_action_due: "2026-11-30" })];
      const needsActionControl = (card: { id: string }) => <b>NEED-{card.id}</b>;
      const owner = render(overdue, "owner", undefined, undefined, undefined, undefined, { needsActionControl });
      expect(owner).toContain("NEED-late");
      expect(owner).not.toContain("NEED-later"); // not due yet: no row, no control
      expect(owner).toMatch(/<div class="row-control"><b>NEED-late<\/b><\/div>/);
      const shared = render(overdue, "shared", undefined, undefined, undefined, undefined, { needsActionControl });
      expect(shared).not.toContain("NEED-");
      expect(shared).not.toContain("row-control");
      expect(render(overdue, "owner")).not.toContain("row-control");
    });
  });
});
