import { renderToStaticMarkup } from "react-dom/server";
import { isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, type Mounted } from "@local/components/hooks-harness";
import { CommitPanel, CommitView, initialTicks, tickedPaths, toggled, type CommitPanelProps, type CommitViewProps } from "@local/components/CommitPanel";
import { BRANCH_FIRST, type GitFile, type GitStatus } from "@local/lib/git-status";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const JOB_MD = "tracker/jobs/2026-10-21-acme-vp/job.md";
const FIELDS = "tracker/jobs/2026-10-21-acme-vp/fields.yaml";
const SITE = "site/app/page.tsx";
const STATUS: GitStatus = {
  branch: "jobs/2026-10-25-local", detached: false, upstream: "origin/jobs/2026-10-25-local", ahead: 1, behind: 0,
  changed: [
    { path: JOB_MD, state: "modified", allowed: true },
    { path: FIELDS, state: "untracked", allowed: true },
    { path: SITE, state: "modified", allowed: false },
  ],
};
const CSRF = "csrf-value";

const view = (over: Partial<CommitViewProps> = {}) =>
  renderToStaticMarkup(
    <CommitView status={STATUS} error={null} ticked={[JOB_MD]} message="chore: save" busy={false} result={null} onToggle={() => undefined} onMessage={() => undefined} onSubmit={() => undefined} onPush={() => undefined} {...over} />,
  );

describe("ticking", () => {
  it("starts with the allowed files only", () => {
    expect(initialTicks(STATUS.changed)).toEqual([JOB_MD, FIELDS]);
  });

  it("leaves the answer bank and its rendering unticked, though they are allowed", () => {
    const files: GitFile[] = [
      { path: JOB_MD, state: "modified", allowed: true },
      { path: "profile/answer-bank.yaml", state: "modified", allowed: true },
      { path: "profile/application-answers.md", state: "modified", allowed: true },
      { path: "research/learnings.md", state: "modified", allowed: true },
    ];
    expect(initialTicks(files)).toEqual([JOB_MD, "research/learnings.md"]);
    expect(tickedPaths(files, ["profile/answer-bank.yaml"])).toEqual(["profile/answer-bank.yaml"]); // still tickable by hand
  });

  it("leaves a find run's scratch files unticked, though they are allowed, and ticks its candidates.json", () => {
    const run = "tracker/candidates/2026-10-26-find-0a1b2c3d";
    const scratch = ["posting-1.json", "posting-25.json", "mail-3.txt", "link.txt", "request.json", ".candidates-x9y8.tmp"].map((name): GitFile => ({ path: `${run}/${name}`, state: "untracked", allowed: true }));
    const files: GitFile[] = [{ path: JOB_MD, state: "modified", allowed: true }, { path: `${run}/candidates.json`, state: "untracked", allowed: true }, ...scratch];
    expect(initialTicks(files)).toEqual([JOB_MD, `${run}/candidates.json`]);
    expect(tickedPaths(files, [scratch[0].path])).toEqual([scratch[0].path]); // still tickable by hand
  });

  it("leaves the temp file a killed write left unticked (job.md, INDEX.md), though it is under tracker/", () => {
    const temps = ["tracker/jobs/2026-10-21-acme-vp/.job.md.4242.ab12cd34.tmp", "tracker/.INDEX.md.4242.tmp", "tracker/jobs/2026-10-21-acme-vp/messages/.2026-10-14-in-acme.md.4242.ab12cd34.tmp"]
      .map((path): GitFile => ({ path, state: "untracked", allowed: true }));
    const files: GitFile[] = [{ path: JOB_MD, state: "modified", allowed: true }, { path: "tracker/INDEX.md", state: "modified", allowed: true }, ...temps];
    expect(initialTicks(files)).toEqual([JOB_MD, "tracker/INDEX.md"]);
    expect(tickedPaths(files, [temps[0].path])).toEqual([temps[0].path]); // still tickable by hand
  });

  it("a file that only looks like scratch elsewhere is still ticked", () => {
    const files: GitFile[] = [
      { path: "tracker/jobs/2026-10-21-acme-vp/link.txt", state: "untracked", allowed: true },
      { path: "tracker/candidates/2026-10-26-find-0a1b2c3d/notes/posting-1.json", state: "untracked", allowed: true },
      { path: "tracker/candidates/posting-1.json", state: "untracked", allowed: true },
    ];
    expect(initialTicks(files)).toEqual(files.map((f) => f.path));
  });

  it("sends ticked and allowed paths in the list's order: a forged tick on a not-allowed or unknown path adds nothing", () => {
    expect(tickedPaths(STATUS.changed, [FIELDS, JOB_MD, SITE, "profile/private-comp.md"])).toEqual([JOB_MD, FIELDS]);
    expect(tickedPaths(STATUS.changed, [])).toEqual([]);
  });

  it("toggles without mutating the list it was given", () => {
    const before = [JOB_MD] as const;
    expect(toggled(before, FIELDS)).toEqual([JOB_MD, FIELDS]);
    expect(toggled(before, JOB_MD)).toEqual([]);
    expect(before).toEqual([JOB_MD]);
  });
});

describe("CommitView", () => {
  it("lists every changed file by name with a tick, and disables the ones that cannot be committed from here", () => {
    const html = view();
    for (const path of [JOB_MD, FIELDS, SITE]) expect(html).toContain(path);
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html.match(/disabled=""/g)?.filter(Boolean)).toHaveLength(1);
    expect(html).toContain("not committed from here");
    expect(html).toContain("Branch");
    expect(html).toContain("origin/jobs/2026-10-25-local");
  });

  it("reflects the ticks: the first file is ticked, the second is not, the not-allowed one never is", () => {
    const boxes = view({ ticked: [JOB_MD, SITE] }).match(/<input type="checkbox"[^>]*>/g) ?? [];
    expect(boxes[0]).toContain('checked=""');
    expect(boxes[1]).not.toContain('checked=""');
    expect(boxes[2]).not.toContain('checked=""');
  });

  it("shows the editable one-line message and a button that counts the ticked files", () => {
    const html = view({ message: "chore: tracker changes from the local manager (2026-10-25)" });
    expect(html).toContain('value="chore: tracker changes from the local manager (2026-10-25)"');
    expect(html).toContain('type="text"');
    expect(html).toContain("Commit and push (1 file)");
    expect(view({ ticked: [JOB_MD, FIELDS] })).toContain("Commit and push (2 files)");
  });

  it("on a trunk it shows the refusal in the command's words and disables the button", () => {
    const html = view({ status: { ...STATUS, branch: "main", upstream: "origin/main" } });
    expect(html).toContain(`Commit will not run on main: ${BRANCH_FIRST}.`); // jf git commit's own sentence
    expect(html).toMatch(/data-testid="commit-submit"[^>]*disabled|disabled=""[^>]*data-testid="commit-submit"/);
  });

  it("on a detached HEAD it refuses too", () => {
    expect(view({ status: { ...STATUS, branch: null, detached: true } })).toContain(`Commit will not run on a detached HEAD: ${BRANCH_FIRST}.`);
  });

  it("on a trunk every checkbox is disabled, not only the not-allowed one", () => {
    const html = view({ status: { ...STATUS, branch: "main", upstream: "origin/main" }, ticked: [] });
    const boxes = html.match(/<input type="checkbox"[^>]*>/g) ?? [];
    expect(boxes).toHaveLength(3);
    for (const box of boxes) expect(box).toContain('disabled=""');
  });

  it("on a feature branch only the not-allowed checkbox is disabled", () => {
    const boxes = view().match(/<input type="checkbox"[^>]*>/g) ?? [];
    expect(boxes.filter((box) => box.includes('disabled=""'))).toHaveLength(1);
  });

  it("offers Push when the branch is ahead and nothing is ticked, and not otherwise", () => {
    const ahead = { ...STATUS, ahead: 2 };
    expect(view({ status: ahead, ticked: [] })).toContain('data-testid="commit-push-only"');
    expect(view({ status: ahead, ticked: [JOB_MD] })).not.toContain("commit-push-only");
    expect(view({ status: { ...STATUS, ahead: 0 }, ticked: [] })).not.toContain("commit-push-only");
    expect(view({ status: { ...ahead, branch: "main", upstream: "origin/main" }, ticked: [] })).not.toContain("commit-push-only");
  });

  it("a push in flight disables the Push button", () => {
    expect(view({ status: { ...STATUS, ahead: 1 }, ticked: [], busy: true })).toMatch(/data-testid="commit-push-only"[^>]*disabled|disabled=""[^>]*data-testid="commit-push-only"/);
  });

  it("more than 200 ticked files: a note and a disabled Commit button", () => {
    const many: GitStatus = { ...STATUS, changed: Array.from({ length: 201 }, (_, i) => ({ path: `tracker/jobs/j${i}/job.md`, state: "modified" as const, allowed: true })) };
    const html = view({ status: many, ticked: many.changed.map((file) => file.path) });
    expect(html).toContain("at most 200 files at a time");
    expect(html).toMatch(/data-testid="commit-submit"[^>]*disabled|disabled=""[^>]*data-testid="commit-submit"/);
    expect(view({ status: many, ticked: many.changed.slice(0, 200).map((file) => file.path) })).not.toContain("at most 200 files at a time");
  });

  it("says so when nothing changed, and when git status is unavailable", () => {
    expect(view({ status: { ...STATUS, changed: [] } })).toContain("Nothing has changed");
    const html = view({ status: null, error: "git status is not available for this workspace" });
    expect(html).toContain("git status is not available");
    expect(html).not.toContain("checkbox");
  });

  it("shows file names only: a path is text, never markup, and no diff or content slot exists", () => {
    const html = view({ status: { ...STATUS, changed: [{ path: "tracker/<img src=x onerror=alert(1)>.md", state: "untracked", allowed: true }] } });
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/<pre|<textarea|diff/i);
  });

  it("shows the result lines, with the error tone as an alert", () => {
    expect(view({ result: { tone: "ok", lines: ["Committed abc1234.", "pushed a to origin/a"] } })).toContain("Committed abc1234.");
    expect(view({ result: { tone: "error", lines: ["nope"] } })).toMatch(/role="alert"[^>]*data-tone="error"|data-tone="error"[^>]*role="alert"/);
  });
});

describe("CommitPanel as shipped", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let dispatched: string[];
  const NEXT: GitStatus = { ...STATUS, ahead: 0, changed: [{ path: SITE, state: "modified", allowed: false }] };

  beforeEach(() => {
    dispatched = [];
    vi.stubGlobal("window", { dispatchEvent: (event: Event) => void dispatched.push(event.type) });
    fetchMock = vi.fn(async (url: string) =>
      url === "/api/git/status"
        ? { ok: true, json: async () => ({ ok: true, status: NEXT }) }
        : { ok: true, json: async () => ({ ok: true, sha: "abc1234", pushed: true, lines: ["Committed abc1234.", "pushed a to origin/a"] }) });
    vi.stubGlobal("fetch", fetchMock);
    refresh.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  const props: CommitPanelProps = { csrf: CSRF, today: "2026-10-25", initial: STATUS, initialError: null };
  const shown = (m: Mounted<CommitPanelProps>): CommitViewProps => {
    expect(isValidElement(m.output)).toBe(true);
    return (m.output as { props: CommitViewProps }).props;
  };
  const commitCall = () => fetchMock.mock.calls.find(([url]) => url === "/api/git/commit");

  it("starts with the allowed files ticked and the generated message", () => {
    const panel = mount(CommitPanel, props);
    expect(shown(panel).ticked).toEqual([JOB_MD, FIELDS]);
    expect(shown(panel).message).toBe("chore: tracker changes from the local manager (2026-10-25)");
    panel.unmount();
  });

  it("ticks nothing on a trunk, where Commit would refuse anyway", () => {
    const onMain: CommitPanelProps = { ...props, initial: { ...STATUS, branch: "main", upstream: "origin/main" } };
    const panel = mount(CommitPanel, onMain);
    expect(shown(panel).ticked).toEqual([]);
    panel.unmount();
  });

  it("sends exactly the ticked paths, the edited message, push true and the csrf header", async () => {
    const panel = mount(CommitPanel, props);
    shown(panel).onToggle(FIELDS); // untick the application record
    shown(panel).onMessage("chore: save the job note");
    shown(panel).onSubmit();
    await vi.waitFor(() => expect(commitCall()).toBeDefined());
    const [, init] = commitCall() as [string, { method: string; headers: Record<string, string>; body: string }];
    expect(init.method).toBe("POST");
    expect(init.headers["x-jf-csrf"]).toBe(CSRF);
    expect(JSON.parse(init.body)).toEqual({ paths: [JOB_MD], message: "chore: save the job note", push: true });
    panel.unmount();
  });

  it("Push sends {paths: [], push: true} with the csrf header and shows the pushed line", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === "/api/git/status"
        ? { ok: true, json: async () => ({ ok: true, status: { ...STATUS, ahead: 0 } }) }
        : { ok: true, json: async () => ({ ok: true, sha: null, pushed: true, lines: ["pushed a to origin/a"] }) });
    const panel = mount(CommitPanel, { ...props, initial: { ...STATUS, ahead: 2 } } as CommitPanelProps);
    shown(panel).onToggle(JOB_MD);
    shown(panel).onToggle(FIELDS);
    shown(panel).onPush();
    await vi.waitFor(() => expect(commitCall()).toBeDefined());
    const [, init] = commitCall() as [string, { headers: Record<string, string>; body: string }];
    expect(init.headers["x-jf-csrf"]).toBe(CSRF);
    expect(JSON.parse(init.body)).toEqual({ paths: [], push: true });
    await vi.waitFor(() => expect(shown(panel).result).toEqual({ tone: "ok", lines: ["pushed a to origin/a"] }));
    panel.unmount();
  });

  it("Push does nothing while a file is ticked (the Commit button is the way then)", () => {
    const panel = mount(CommitPanel, { ...props, initial: { ...STATUS, ahead: 2 } } as CommitPanelProps);
    shown(panel).onPush();
    expect(commitCall()).toBeUndefined();
    panel.unmount();
  });

  it("refuses on the page when more than 200 files are ticked, with no request", () => {
    const many: GitStatus = { ...STATUS, changed: Array.from({ length: 201 }, (_, i) => ({ path: `tracker/jobs/j${i}/job.md`, state: "modified" as const, allowed: true })) };
    const panel = mount(CommitPanel, { ...props, initial: many } as CommitPanelProps);
    shown(panel).onSubmit();
    expect(commitCall()).toBeUndefined();
    expect(shown(panel).result).toEqual({ tone: "error", lines: ["at most 200 files at a time"] });
    panel.unmount();
  });

  it("a not-allowed file is never sent, even if ticked", async () => {
    const panel = mount(CommitPanel, props);
    shown(panel).onToggle(SITE);
    shown(panel).onSubmit();
    await vi.waitFor(() => expect(commitCall()).toBeDefined());
    const [, init] = commitCall() as [string, { body: string }];
    expect((JSON.parse(init.body) as { paths: string[] }).paths).toEqual([JOB_MD, FIELDS]);
    panel.unmount();
  });

  it("refuses on the page, with no request, when nothing is ticked", () => {
    const panel = mount(CommitPanel, props);
    shown(panel).onToggle(JOB_MD);
    shown(panel).onToggle(FIELDS);
    shown(panel).onSubmit();
    expect(commitCall()).toBeUndefined();
    expect(shown(panel).result).toEqual({ tone: "error", lines: ["Tick at least one file to commit."] });
    panel.unmount();
  });

  it("shows the result, re-reads the status, drops ticks for files that are gone, tells the chip and refreshes the page", async () => {
    const panel = mount(CommitPanel, props);
    shown(panel).onSubmit();
    await vi.waitFor(() => expect(shown(panel).status).toEqual(NEXT));
    expect(shown(panel).result).toEqual({ tone: "ok", lines: ["Committed abc1234.", "pushed a to origin/a"] });
    expect(shown(panel).ticked).toEqual([]);
    expect(dispatched).toEqual(["jf-git-changed"]);
    expect(refresh).toHaveBeenCalledTimes(1);
    panel.unmount();
  });

  it("shows the route's refusal text, and keeps the sha line when the commit worked and the push did not", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === "/api/git/status"
        ? { ok: true, json: async () => ({ ok: true, status: STATUS }) }
        : { ok: false, json: async () => ({ ok: false, sha: "abc1234", pushed: false, lines: ["Committed abc1234."], error: `Push will not run on main: ${BRANCH_FIRST}.` }) });
    const panel = mount(CommitPanel, props);
    shown(panel).onSubmit();
    await vi.waitFor(() => expect(shown(panel).result?.tone).toBe("error"));
    expect(shown(panel).result?.lines).toEqual(["Committed abc1234.", `Push will not run on main: ${BRANCH_FIRST}.`]);
    panel.unmount();
  });

  it("a refusal before anything was committed shows the refusal only", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === "/api/git/status" ? { ok: true, json: async () => ({ ok: true, status: STATUS }) } : { ok: false, json: async () => ({ ok: false, error: "Claude is working on x; wait or cancel." }) });
    const panel = mount(CommitPanel, props);
    shown(panel).onSubmit();
    await vi.waitFor(() => expect(shown(panel).result?.tone).toBe("error"));
    expect(shown(panel).result?.lines).toEqual(["Claude is working on x; wait or cancel."]);
    panel.unmount();
  });

  it("a network failure shows a fixed line", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/git/commit") throw new Error("down");
      return { ok: true, json: async () => ({ ok: true, status: STATUS }) };
    });
    const panel = mount(CommitPanel, props);
    shown(panel).onSubmit();
    await vi.waitFor(() => expect(shown(panel).result?.tone).toBe("error"));
    expect(shown(panel).result?.lines).toEqual(["That did not go through."]);
    panel.unmount();
  });
});
