import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, type Mounted } from "@local/components/hooks-harness";
import { GIT_CHANGED_EVENT, GIT_POLL_MS, GitChip, GitChipView } from "@local/components/GitChip";
import type { GitCounts } from "@local/lib/git-status";

// The shipped component, with effects that really run: React's hooks are swapped for the harness's.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const harness = await import("@local/components/hooks-harness");
  return { ...actual, useState: harness.useState, useRef: harness.useRef, useEffect: harness.useEffect };
});

// Pass-through that records the props the chip gives its Link (a rendered anchor does not show `prefetch`).
const linkProps = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("next/link", () => ({
  default: (props: Record<string, unknown> & { children?: unknown }) => {
    linkProps.push(props);
    const { prefetch: _prefetch, children, ...rest } = props;
    return <a {...(rest as object)}>{children as never}</a>;
  },
}));

const CLEAN: GitCounts = { branch: "jobs/x", ahead: 0, behind: 0, changed: 0 };
const DIRTY: GitCounts = { branch: "jobs/x", ahead: 2, behind: 1, changed: 3 };

describe("GitChipView", () => {
  it("shows the three counts, links to /commit and carries no alert tone when all are zero", () => {
    const html = renderToStaticMarkup(<GitChipView counts={CLEAN} />);
    expect(html).toContain("0 changed · 0 to push · 0 behind");
    expect(html).toContain('href="/commit"');
    expect(html).not.toContain("data-tone");
  });

  it("does not prefetch the Commit page: every page in the header would otherwise ask for it on view", () => {
    linkProps.length = 0;
    renderToStaticMarkup(<GitChipView counts={CLEAN} />);
    expect(linkProps).toHaveLength(1);
    expect(linkProps[0].href).toBe("/commit");
    expect(linkProps[0].prefetch).toBe(false);
  });

  it("shows the alert tone and the counts when any count is not zero", () => {
    const html = renderToStaticMarkup(<GitChipView counts={DIRTY} />);
    expect(html).toContain("3 changed · 2 to push · 1 behind");
    expect(html).toContain('data-tone="alert"');
  });

  it.each([
    ["only changed", { ...CLEAN, changed: 1 }],
    ["only ahead", { ...CLEAN, ahead: 1 }],
    ["only behind", { ...CLEAN, behind: 1 }],
  ])("is alert for %s", (_name, counts) => {
    expect(renderToStaticMarkup(<GitChipView counts={counts} />)).toContain('data-tone="alert"');
  });

  it("reserves the chip's room with a hidden placeholder before the first read, so the header does not move", () => {
    const html = renderToStaticMarkup(<GitChipView counts={undefined} />);
    expect(html).toContain("lm-git-pending");
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("<a");
  });

  it("renders nothing when there is no git status for this workspace", () => {
    expect(renderToStaticMarkup(<GitChipView counts={null} />)).toBe("");
  });
});

describe("GitChip polling", () => {
  let listeners: Map<string, () => void>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    listeners = new Map();
    vi.stubGlobal("window", {
      addEventListener: (name: string, fn: () => void) => void listeners.set(name, fn),
      removeEventListener: (name: string) => void listeners.delete(name),
    });
    fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, counts: DIRTY }) }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const flush = () => vi.advanceTimersByTimeAsync(0);
  const shown = (view: Mounted<object>) => renderToStaticMarkup(view.output as never);

  it("shows the placeholder first, then reads the counts on mount and every 30 seconds, and stops on unmount", async () => {
    const view = mount(GitChip, {});
    expect(shown(view)).toContain("lm-git-pending");
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(shown(view)).toContain("3 changed · 2 to push · 1 behind");
    await vi.advanceTimersByTimeAsync(GIT_POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    view.unmount();
    await vi.advanceTimersByTimeAsync(GIT_POLL_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(0);
  });

  it("reads the counts-only route and never the status route, so no file name reaches the header", async () => {
    const view = mount(GitChip, {});
    await flush();
    expect(fetchMock).toHaveBeenCalledWith("/api/git/counts");
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain("/api/git/status");
    view.unmount();
  });

  it("drops any other key in the answer: a file list in the response never reaches the page", async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ ok: true, counts: { ...DIRTY, changedFiles: ["tracker/jobs/a/fields.yaml"] } }) }));
    const view = mount(GitChip, {});
    await flush();
    expect(shown(view)).not.toContain("fields.yaml");
    view.unmount();
  });

  it("reads again at once when the Commit page says the tree changed", async () => {
    const view = mount(GitChip, {});
    await flush();
    listeners.get(GIT_CHANGED_EVENT)?.();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("shows no chip when the route refuses or the answer is not counts", async () => {
    fetchMock.mockImplementation(async () => ({ ok: false, json: async () => ({ ok: false, error: "x" }) }));
    const view = mount(GitChip, {});
    await flush();
    expect(shown(view)).toBe("");
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ ok: true, counts: { branch: 5 } }) }));
    await vi.advanceTimersByTimeAsync(GIT_POLL_MS);
    expect(shown(view)).toBe("");
    view.unmount();
  });
});
