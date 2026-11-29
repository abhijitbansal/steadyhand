import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Explainer } from "@/lib/explainers";
import { entryProblems } from "@/lib/testing/explainer-checks";
import { Block, Fold } from "./Block";
import { attachDrawer, ExplainerContent, isBackdropClick, type DrawerDialog } from "./ExplainerDrawer";
import { DrawerBoundary, InfoButton } from "./InfoButton";

const INFO: Explainer = {
  title: "Needs action now",
  what: "Follow-ups that are overdue or due today, most overdue first, so nothing waits unseen.",
  from: "The tracker, read when the page loads.",
  actions: [
    { name: "Open the job", does: "Opens the job's own page.", never: "Never changes the job." },
    { name: "Filter", does: "Narrows the list as you type." },
  ],
};

/**
 * A stand-in for a <dialog>: showModal opens it, close() closes it and fires "close" the way the browser does. With `later` the event
 * is queued (a microtask), as in the browser, where it fires after the task that closed the dialog.
 */
function fakeDialog(later = false) {
  const listeners = new Set<() => void>();
  const dialog: DrawerDialog & { shown: number } = {
    open: false,
    shown: 0,
    showModal() { this.open = true; this.shown += 1; },
    close() {
      if (!this.open) return;
      this.open = false;
      const fire = () => { for (const listener of [...listeners]) listener(); };
      if (later) queueMicrotask(fire);
      else fire();
    },
    addEventListener(_type, listener) { listeners.add(listener); },
    removeEventListener(_type, listener) { listeners.delete(listener); },
  };
  return { dialog, listeners };
}

describe("ExplainerContent", () => {
  const html = renderToStaticMarkup(<ExplainerContent info={INFO} titleId="t1" onClose={() => undefined} />);

  it("shows the title as the heading the dialog is named by, and a Close button", () => {
    expect(html).toContain('<h2 id="t1">Needs action now</h2>');
    expect(html).toContain('<button type="button" class="explainer-close">Close</button>');
  });

  it("has the three parts in order: What this is, Where the data comes from, Buttons", () => {
    const at = ["What this is", "Where the data comes from", "Buttons"].map((heading) => html.indexOf(`<h3>${heading}</h3>`));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toContain(INFO.what);
    expect(html).toContain(INFO.from);
  });

  it("lists each button with what it does, and a Never line only for the one that has one", () => {
    expect(html).toContain("<dt>Open the job</dt>");
    expect(html).toContain("Opens the job&#x27;s own page.");
    expect(html.match(/class="explainer-never"/g)).toHaveLength(1);
    expect(html).toContain('<p class="explainer-never">Never changes the job.</p>');
    expect(html).not.toContain("<strong>Never");
  });

  it("says so when a section has no buttons", () => {
    const bare = renderToStaticMarkup(<ExplainerContent info={{ ...INFO, actions: [] }} titleId="t2" onClose={() => undefined} />);
    expect(bare).toContain("This section has no buttons of its own.");
    expect(bare).not.toContain("<dl");
  });
});

describe("InfoButton, Block and Fold", () => {
  it("renders only the button until it is pressed (no dialog in the page), named after the section", () => {
    const html = renderToStaticMarkup(<InfoButton info={INFO} />);
    expect(html).toContain('aria-label="About this section: Needs action now"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("<dialog");
  });

  it("Block puts the button after the heading, outside it, so the heading's own name stays the title", () => {
    const html = renderToStaticMarkup(<Block id="x" title="Needs action now" count={2} info={INFO}><p>rows</p></Block>);
    expect(html).toMatch(/<h2 id="x-h">Needs action now<span class="count">2<\/span><\/h2><button/);
  });

  it("Block without info renders what it did before", () => {
    expect(renderToStaticMarkup(<Block id="x" title="T"><p>rows</p></Block>)).not.toContain("info-btn");
  });

  it("Fold keeps the count and the hint in the summary and puts the button between the title and the hint", () => {
    const html = renderToStaticMarkup(<Fold id="y" title="Past" count={3} hint="Closed jobs." info={INFO}><p>rows</p></Fold>);
    expect(html).toMatch(/<summary>.*<h2[^>]*>Past<span class="count">3<\/span><\/h2>.*<button[^>]*info-btn.*<span class="hint">Closed jobs\.<\/span><\/summary>/s);
  });
});

describe("attachDrawer (opening, closing and where focus goes)", () => {
  it("opens the dialog as a modal once", () => {
    const { dialog } = fakeDialog();
    attachDrawer(dialog, { focus: vi.fn() }, vi.fn());
    expect(dialog.open).toBe(true);
    expect(dialog.shown).toBe(1);
  });

  it("when the dialog closes (Escape, Close or the backdrop all end in a close event) it reports it and returns focus to the opener", () => {
    const { dialog } = fakeDialog();
    const opener = { focus: vi.fn() };
    const onClosed = vi.fn();
    attachDrawer(dialog, opener, onClosed);
    dialog.close();
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(opener.focus).toHaveBeenCalledTimes(1);
  });

  it("copes with no opener (the button left the page)", () => {
    const { dialog } = fakeDialog();
    const onClosed = vi.fn();
    attachDrawer(dialog, null, onClosed);
    dialog.close();
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("cleanup stops listening and closes a dialog still open without reporting a close", () => {
    const { dialog, listeners } = fakeDialog();
    const opener = { focus: vi.fn() };
    const onClosed = vi.fn();
    const cleanup = attachDrawer(dialog, opener, onClosed);
    cleanup();
    expect(dialog.open).toBe(false);
    expect(listeners.size).toBe(0);
    expect(onClosed).not.toHaveBeenCalled();
    expect(opener.focus).not.toHaveBeenCalled();
  });
});

describe("attachDrawer under StrictMode (mount, cleanup, mount) with the close event arriving late", () => {
  it("a stale close from the first cleanup does not close the drawer that the second mount reopened", async () => {
    const { dialog, listeners } = fakeDialog(true);
    const opener = { focus: vi.fn() };
    const onClosed = vi.fn();
    const first = attachDrawer(dialog, opener, onClosed);
    first(); // StrictMode's cleanup: closes the open dialog, and its close event is still on its way
    const second = attachDrawer(dialog, opener, onClosed); // the remount shows it again
    await Promise.resolve();
    await Promise.resolve();
    expect(dialog.open).toBe(true);
    expect(onClosed).not.toHaveBeenCalled();
    expect(opener.focus).not.toHaveBeenCalled();
    expect(listeners.size).toBe(1);

    dialog.close(); // a real close (Escape, Close, backdrop)
    await Promise.resolve();
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(opener.focus).toHaveBeenCalledTimes(1);
    second();
  });

  it("a real close that arrives late still reports and returns focus", async () => {
    const { dialog } = fakeDialog(true);
    const opener = { focus: vi.fn() };
    const onClosed = vi.fn();
    attachDrawer(dialog, opener, onClosed);
    dialog.close();
    expect(onClosed).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(opener.focus).toHaveBeenCalledTimes(1);
  });
});

describe("isBackdropClick", () => {
  const box = {};
  const child = {};
  it("is a click that started and ended on the dialog box", () => {
    expect(isBackdropClick(true, box, box)).toBe(true);
  });
  it("is not a click inside the content, a keyboard click (no press) or a drag that began inside and ended on the backdrop", () => {
    expect(isBackdropClick(true, child, box)).toBe(false);
    expect(isBackdropClick(false, box, box)).toBe(false);
  });
});

describe("the wording guard applies to what the drawer shows", () => {
  it("accepts the sample and flags a pronoun", () => {
    expect(entryProblems("sample", INFO)).toEqual([]);
    expect(entryProblems("sample", { ...INFO, what: `${INFO.what} It is his list.` }).join()).toMatch(/pronoun/);
  });
});

describe("DrawerBoundary (the drawer's code could not load)", () => {
  it("turns an error from the lazy drawer into a closed state: nothing is drawn and the button is told to reset", () => {
    expect(DrawerBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    const onError = vi.fn();
    const boundary = new DrawerBoundary({ onError, children: "drawer" });
    boundary.componentDidCatch();
    expect(onError).toHaveBeenCalledTimes(1);
    boundary.state = { failed: true };
    expect(boundary.render()).toBeNull();
  });

  it("draws its children while nothing has failed", () => {
    const boundary = new DrawerBoundary({ onError: vi.fn(), children: "drawer" });
    expect(boundary.render()).toBe("drawer");
  });
});
