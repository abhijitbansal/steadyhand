import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CandidatesView, decisionBody, ignoreAll, sendDecision, startScore, type CandidatesViewProps } from "@local/components/CandidatesReview";
import { SCORE_CONFIRM, type Post } from "@local/lib/find-client";
import type { CandidateItem, CandidateRun } from "@local/lib/types";

const RUN = "2026-10-26-find-0a1b2c3d";
const noop = () => undefined;
const item = (n: number, over: Partial<CandidateItem> = {}): CandidateItem => ({
  id: `c${n}`, company: `Zeta Labs ${n}`, title: `VP Engineering ${n}`, location: "Remote - US", url: `https://boards.example/zeta/${n}`, source: "web-search",
  pay_text: null, reason: null, score: null, band: null, filtered: null, ...over,
});
const run = (items: CandidateItem[], over: Partial<CandidateRun> = {}): CandidateRun => ({ run: RUN, mode: "free", via: "manager", started: "2026-10-26T10:00:00+00:00", received: items.length, items, ...over });
const base: CandidatesViewProps = { runs: [], unreadable: 0, busy: false, outcome: null, scoreAvailability: { available: true, reason: null, hint: null }, onDecide: noop, onIgnoreAll: noop, onScore: noop };
const render = (runs: CandidateRun[], over: Partial<CandidatesViewProps> = {}) => renderToStaticMarkup(<CandidatesView {...base} runs={runs} {...over} />);
const OK: Post = async () => ({ status: 200, body: { ok: true, lines: ["x", "0 problem(s)"], validate: 0 } });

describe("CandidatesReview", () => {
  it("shows every source of a row in line, each with its day", () => {
    const html = render([run([item(1, { sources: [{ source: "ats", found: "2026-10-20" }, { source: "linkedin-alert", found: "2026-10-26" }] })])]);
    expect(html).toContain("Auto search (company job board) · 2026-10-20");
    expect(html).toContain("LinkedIn job alert · 2026-10-26");
    expect(html.match(/data-testid="cand-source"/g)).toHaveLength(2);
  });

  it("a row with a suggested link shows it as found by search, please check, with the host as its text", () => {
    const html = render([run([item(1, { apply_url_suggested: "https://jobs.ashbyhq.com/zeta/abc?gh_jid=7" })])]);
    expect(html).toContain("Application link found by search, please check:");
    expect(html).toMatch(/<a [^>]*data-testid="cand-suggested-link"[^>]*href="https:\/\/jobs\.ashbyhq\.com\/zeta\/abc\?gh_jid=7"[^>]*>jobs\.ashbyhq\.com<\/a>/);
    expect(html).toMatch(/data-testid="cand-suggested-link"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
    expect(render([run([item(1)])])).not.toContain("found by search");
    expect(render([run([item(1, { apply_url_suggested: null })])])).not.toContain("found by search");
  });

  it("a suggested link that is not an https address is shown as plain text, never as a link", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "http://x.example/a", "ftp://x.example/a", "not a url"]) {
      const html = render([run([item(1, { apply_url_suggested: bad })])]);
      const block = html.match(/data-testid="cand-suggested".*?<\/p>/)?.[0] ?? "";
      expect(block, bad).toContain("found by search, please check");
      expect(block, bad).not.toContain("<a ");
      expect(block, bad).not.toContain("href=");
      expect(html, bad).not.toContain("cand-suggested-link");
    }
  });

  it("a LinkedIn result's row shows its posting key", () => {
    const html = render([run([item(1, { source: "linkedin-alert", source_id: "linkedin:3921874550", url: "https://www.linkedin.com/jobs/view/3921874550/" })])]);
    expect(html).toMatch(/data-testid="cand-key"[^>]*>linkedin:3921874550</);
    expect(render([run([item(1, { source_id: "web:acme/12" })])])).not.toContain("cand-key"); // only a LinkedIn key is shown: other keys are a site's own ids
    expect(render([run([item(1, { source: "linkedin-alert", source_id: null })])])).not.toContain("cand-key"); // withheld
  });

  it("falls back to the row's one source and its run's day", () => {
    expect(render([run([item(1)])])).toContain("Web search · 2026-10-26");
  });

  it("lists rows of every run together, highest score first, by default", () => {
    const other = run([item(2, { score: 90 })], { run: "2026-10-27-find-0a1b2c3e" });
    const html = render([run([item(1, { score: 40 })]), other]);
    expect(html).toContain('data-testid="cand-sort"');
    expect(html).toContain('data-testid="cand-flat"');
    expect(html.indexOf("Zeta Labs 2")).toBeLessThan(html.indexOf("Zeta Labs 1"));
  });

  it("hides rows under the score floor", () => {
    const html = render([run([item(1, { score: 40 }), item(2, { score: 90 })])], { floor: 70 });
    expect(html).toContain("Zeta Labs 2");
    expect(html).not.toContain("Zeta Labs 1");
  });

  it("says so when the floor hides every row", () => {
    expect(render([run([item(1, { score: 40 })])], { floor: 70 })).toContain("No results at this score");
  });

  it("still offers Score and the filtered rows when sorted", () => {
    const html = render([run([item(1), item(2, { filtered: "title filter" })])], { sort: "company" });
    expect(html).toContain('data-testid="cand-score"');
    expect(html).toContain('data-testid="cand-ignore-all"');
    expect(html.match(/data-testid="cand-add"/g)).toHaveLength(2);
  });

  it("does not offer the sort when there is nothing to sort", () => {
    expect(render([])).not.toContain('data-testid="cand-sort"');
  });

  it("shows company, title, location, posted pay, source label, link, score with band and reason", () => {
    const html = render([run([item(1, { pay_text: "$180,000 - $220,000", score: 72, band: "good", reason: "Platform org at scale" })])]);
    expect(html).toContain("Zeta Labs 1");
    expect(html).toContain("VP Engineering 1");
    expect(html).toContain("Remote - US");
    expect(html).toContain("$180,000 - $220,000");
    expect(html).toContain("Web search");
    expect(html).toMatch(/<a [^>]*href="https:\/\/boards\.example\/zeta\/1"[^>]*target="_blank"[^>]*rel="noreferrer noopener"/);
    expect(html).toContain("72");
    expect(html).toContain("good");
    expect(html).toContain("Platform org at scale");
  });

  it("says so when there is no pay, no score and no link", () => {
    const html = render([run([item(1, { url: null })])]);
    expect(html).toContain("No pay posted");
    expect(html).toContain("Not scored yet");
    expect(html).toContain("Link withheld");
    expect(html).not.toContain("<a ");
  });

  it("renders a link only for an http(s) address", () => {
    const html = render([run([item(1, { url: "javascript:alert(1)" })])]);
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Link withheld");
  });

  it("offers Add, Ignore posting and Ignore company with an optional reason on every row", () => {
    const html = render([run([item(1), item(2)])]);
    expect(html.match(/data-testid="cand-add"/g)).toHaveLength(2);
    expect(html.match(/data-testid="cand-ignore-posting"/g)).toHaveLength(2);
    expect(html.match(/data-testid="cand-ignore-company"/g)).toHaveLength(2);
    expect(html.match(/<input[^>]*maxLength="300"/g)).toHaveLength(2);
    expect(html).toContain(">Add<");
    expect(html).toContain(">Ignore posting<");
    expect(html).toContain(">Ignore company<");
  });

  it("puts the title-filtered rows under a collapsed Filtered by title with Ignore all", () => {
    const html = render([run([item(1), item(2, { filtered: "title filter" }), item(3, { filtered: "title filter" })])]);
    const [open, filtered] = html.split("Filtered by title");
    expect(open).toContain("Zeta Labs 1");
    expect(open).not.toContain("Zeta Labs 2");
    expect(filtered).toContain("Zeta Labs 2");
    expect(filtered).toContain("Zeta Labs 3");
    expect(filtered).toContain('data-testid="cand-ignore-all"');
    expect(html).toContain("Filtered by title (2)");
    expect(html).toMatch(/<details(?![^>]*\bopen\b)[^>]*>/);
  });

  it("has a Score button only when a row has no score", () => {
    expect(render([run([item(1), item(2, { score: 80, band: "strong" })])])).toContain('data-testid="cand-score"');
    expect(render([run([item(1, { score: 70, band: "good" })])])).not.toContain('data-testid="cand-score"');
    expect(render([run([item(1, { filtered: "title filter" })])])).not.toContain('data-testid="cand-score"');
    expect(render([run([item(1)])], { scoreAvailability: { available: false, reason: "This workspace has no search criteria.", hint: null } })).toMatch(/data-testid="cand-score"[^>]*disabled/);
  });

  it("nests its headings under the page's Results: a run is an h3 and a candidate an h4, and it adds no h1 or h2", () => {
    const html = render([run([item(1)])]);
    expect(html).toMatch(/<h3 class="lm-cand-run-head"/);
    expect(html).toMatch(/<h4 class="lm-cand-head"/);
    expect(html).not.toMatch(/<h[12]\b/);
  });

  it("says so when a run could not be read, and then does not claim nothing is waiting", () => {
    const note = "Some results could not be read; run jf validate";
    expect(render([run([item(1)])], { unreadable: 1 })).toContain(note);
    const empty = render([], { unreadable: 2 });
    expect(empty).toContain(note);
    expect(empty).not.toContain("No results waiting");
    expect(render([run([item(1)])])).not.toContain(note);
  });

  it("says when there is nothing to decide", () => {
    expect(render([])).toContain("No results waiting");
  });

  it("disables every decision while one is in flight and shows the outcome", () => {
    const html = render([run([item(1)])], { busy: true, outcome: { tone: "error", text: ["title holds text the exports refuse; ignore this candidate instead"] } });
    expect(html).toMatch(/data-testid="cand-add"[^>]*disabled/);
    expect(html).toContain("title holds text the exports refuse; ignore this candidate instead");
    expect(html).toContain('data-tone="error"');
  });

  it("sends one decision per click with the optional reason", async () => {
    expect(decisionBody(RUN, "c1", "accept", "typed but unused")).toEqual({ run: RUN, item: "c1", decision: "accept" });
    expect(decisionBody(RUN, "c1", "ignore-posting", "  too junior  ")).toEqual({ run: RUN, item: "c1", decision: "ignore-posting", reason: "too junior" });
    expect(decisionBody(RUN, "c1", "ignore-company", "   ")).toEqual({ run: RUN, item: "c1", decision: "ignore-company" });
    const post = vi.fn<Post>(OK);
    const out = await sendDecision(post, "tok", RUN, "c2", "ignore-company", "seen it");
    expect(post.mock.calls).toEqual([["/api/candidates/decide", "tok", { run: RUN, item: "c2", decision: "ignore-company", reason: "seen it" }]]);
    expect(out).toMatchObject({ tone: "ok" });
  });

  it("shows jf's refusal text as it is and never echoes the candidate", async () => {
    const refusal = "error: title holds text the exports refuse; ignore this candidate instead";
    const out = await sendDecision(async () => ({ status: 422, body: { ok: false, lines: [refusal], validate: -1 } }), "tok", RUN, "c1", "accept", "");
    expect(out).toEqual({ tone: "error", text: [refusal] });
    const down = await sendDecision(async () => { throw new Error("Zeta Labs 250000"); }, "tok", RUN, "c1", "accept", "");
    expect(JSON.stringify(down)).not.toContain("Zeta");
    expect(down.tone).toBe("error");
    const busy = await sendDecision(async () => ({ status: 409, body: { ok: false, error: "Claude is working on a job search; wait or cancel." } }), "tok", RUN, "c1", "accept", "");
    expect(busy).toEqual({ tone: "error", text: ["Claude is working on a job search; wait or cancel."] });
  });

  it("Ignore all sends one request per row, one after the other, and stops at the first failure", async () => {
    let inFlight = 0;
    let overlapped = false;
    const seen: string[] = [];
    const post: Post = async (_path, _csrf, body) => {
      inFlight += 1;
      overlapped ||= inFlight > 1;
      seen.push((body as { item: string }).item);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return (body as { item: string }).item === "c3" ? { status: 422, body: { ok: false, lines: ["refused"], validate: -1 } } : { status: 200, body: { ok: true, lines: [], validate: 0 } };
    };
    const out = await ignoreAll(post, "tok", RUN, ["c1", "c2", "c3", "c4"]);
    expect(seen).toEqual(["c1", "c2", "c3"]);
    expect(overlapped).toBe(false);
    expect(out).toEqual({ tone: "error", text: ["Ignored 2 of 4. refused"] });
    const all = await ignoreAll(OK, "tok", RUN, ["c1", "c2"]);
    expect(all).toEqual({ tone: "ok", text: ["Ignored 2 of 2."] });
  });

  it("Ignore all ignores each posting (not the company) and names the reason after the filter", async () => {
    const post = vi.fn<Post>(OK);
    await ignoreAll(post, "tok", RUN, ["c1"]);
    expect(post.mock.calls[0][2]).toEqual({ run: RUN, item: "c1", decision: "ignore-posting", reason: "title filter" });
  });

  it("Score confirms first and starts a scoring run for that run id", async () => {
    const post = vi.fn<Post>(async () => ({ status: 202, body: { status: { state: "running" } } }));
    expect(await startScore(post, "tok", RUN, () => false)).toBeNull();
    expect(post).not.toHaveBeenCalled();
    const confirm = vi.fn((_message: string) => true);
    const out = await startScore(post, "tok", RUN, confirm);
    expect(confirm.mock.calls[0][0]).toBe(SCORE_CONFIRM);
    expect(post.mock.calls).toEqual([["/api/run", "tok", { kind: "find-jobs", mode: "score", target: RUN }]]);
    expect(out?.tone).toBe("ok");
    const refused = await startScore(async () => ({ status: 422, body: { ok: false, error: "This workspace has no search criteria." } }), "tok", RUN, () => true);
    expect(refused).toEqual({ tone: "error", text: ["This workspace has no search criteria."] });
  });
});
