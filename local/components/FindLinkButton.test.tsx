import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FindLinkView, startLinkFind } from "@local/components/FindLinkButton";
import { FIND_LINK_CONFIRM } from "@local/lib/documents-copy";
import type { Post } from "@local/lib/find-client";

const JOB = "2026-10-21-acme-vp";
const YES = { available: true, reason: null, hint: null };
const render = (over: Partial<Parameters<typeof FindLinkView>[0]> = {}) =>
  renderToStaticMarkup(<FindLinkView availability={YES} busy={false} outcome={null} onFind={() => undefined} {...over} />);

describe("FindLinkButton", () => {
  it("offers Find application link, enabled when a link search could start", () => {
    const html = render();
    expect(html).toContain(">Find application link<");
    expect(html).not.toMatch(/data-testid="find-link"[^>]*disabled/);
  });

  it("is disabled with the reason when the search cannot start, and while a request is in flight", () => {
    const html = render({ availability: { available: false, reason: "Claude will not edit the tracker on main.", hint: null } });
    expect(html).toMatch(/data-testid="find-link"[^>]*disabled/);
    expect(html).toContain("will not edit the tracker on main");
    expect(render({ busy: true })).toMatch(/data-testid="find-link"[^>]*disabled/);
  });

  it("confirms with the link search text, then starts a link run for that job and says to watch the run panel", async () => {
    const post = vi.fn<Post>(async () => ({ status: 202, body: { status: { state: "running" } } }));
    const announce = vi.fn();
    expect(await startLinkFind(post, "tok", JOB, () => false, announce)).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
    const confirm = vi.fn((_message: string) => true);
    const out = await startLinkFind(post, "tok", JOB, confirm, announce);
    expect(confirm.mock.calls[0][0]).toBe(FIND_LINK_CONFIRM);
    expect(FIND_LINK_CONFIRM).toContain("It may search and open web pages.");
    expect(post.mock.calls).toEqual([["/api/run", "tok", { kind: "find-jobs", mode: "link", job: JOB }]]);
    expect(out?.tone).toBe("ok");
    expect(out?.text).toEqual(["Claude is looking for the application page. Watch the run panel; a link it finds waits here for you to confirm."]);
  });

  it("fires the run-started announcement with the 202's status, and only on a 202", async () => {
    const status = { state: "running", run_id: "a".repeat(16) };
    const announce = vi.fn();
    await startLinkFind(async () => ({ status: 202, body: { status } }), "tok", JOB, () => true, announce);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(status);
    const refused = vi.fn();
    await startLinkFind(async () => ({ status: 409, body: { ok: false, error: "busy" } }), "tok", JOB, () => true, refused);
    await startLinkFind(async () => { throw new Error("x"); }, "tok", JOB, () => true, refused);
    expect(refused).not.toHaveBeenCalled();
  });

  it("without a window to tell (the default announcement), a 202 still answers ok", async () => {
    const out = await startLinkFind(async () => ({ status: 202, body: { status: { state: "running" } } }), "tok", JOB, () => true);
    expect(out?.tone).toBe("ok");
  });

  const POSTING = "https://www.linkedin.com/jobs/view/4482159029/";

  it("after a search that found nothing says so, and how to take the address from LinkedIn", () => {
    const html = render({ note: { state: "miss" }, posting: POSTING, outcome: { tone: "ok", text: ["Claude is looking for the application page."] } });
    expect(html).toContain("No application link found.");
    expect(html).toContain("press Apply");
    expect(html).toMatch(new RegExp(`<a[^>]*href="${POSTING}"[^>]*>Open the LinkedIn posting</a>`));
    expect(html).not.toContain("Claude is looking");
  });

  it("says it is looking from the run itself, so the line survives a move away and back", () => {
    expect(render({ note: { state: "looking" } })).toContain("Claude is looking for the application page.");
    expect(render({ note: { state: "reading" } })).toContain("Finished. Reading the result.");
  });

  it("a failed run shows its reason with the same way out", () => {
    const html = render({ note: { state: "failed", text: "The run did not finish." }, posting: POSTING });
    expect(html).toContain("The run did not finish.");
    expect(html).toContain("Open the LinkedIn posting");
  });

  it("a refused press shows the refusal over an older run's result", () => {
    const html = render({ note: { state: "miss" }, outcome: { tone: "error", text: ["Claude is busy."] } });
    expect(html).toContain("Claude is busy.");
    expect(html).not.toContain("No application link found.");
  });

  it("shows the route's refusal as it is", async () => {
    const out = await startLinkFind(async () => ({ status: 409, body: { ok: false, error: "Claude is working on a job search; wait or cancel." } }), "tok", JOB, () => true);
    expect(out).toEqual({ tone: "error", text: ["Claude is working on a job search; wait or cancel."] });
    const down = await startLinkFind(async () => { throw new Error("x"); }, "tok", JOB, () => true);
    expect(down?.tone).toBe("error");
  });
});
