import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The hooks are stood in for (the site tests run in node, no DOM): state is a settable cell, effects do not run.
const cell = vi.hoisted(() => ({ choice: "system", set: undefined as unknown as (value: string) => void }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useState: () => [cell.choice, (value: string) => cell.set(value)], useEffect: () => undefined };
});

import { ThemeSwitch } from "./ThemeSwitch";

function fakeBrowser(reduced: boolean) {
  const store = new Map<string, string>();
  const dataset: Record<string, string | undefined> = {};
  const startViewTransition = vi.fn((update: () => void) => { update(); return { finished: Promise.resolve() }; });
  vi.stubGlobal("document", {
    documentElement: { dataset, style: { setProperty: () => undefined, removeProperty: () => undefined }, classList: { add: () => undefined, remove: () => undefined } },
    startViewTransition,
  });
  vi.stubGlobal("window", { innerWidth: 800, innerHeight: 600 });
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  return { store, dataset, startViewTransition };
}

function press() {
  const tree = ThemeSwitch() as unknown as { props: { onClick: (e: unknown) => void } };
  tree.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 700, top: 10, width: 32, height: 32 }) } });
}

describe("ThemeSwitch", () => {
  const set = vi.fn();
  beforeEach(() => { cell.choice = "system"; set.mockReset(); cell.set = set; });
  afterEach(() => vi.unstubAllGlobals());

  it("is one button that names the current choice and the next one, with all three icons", () => {
    const html = renderToStaticMarkup(<ThemeSwitch />);
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Theme: System. Click for Light"');
    expect(html).toContain("ico-sun");
    expect(html).toContain("ico-moon");
    expect(html).toContain("ico-system");
    expect(html).toContain('data-choice="system"');
  });

  it("sets data-theme, stores the choice and removes it for system", () => {
    const env = fakeBrowser(true);
    press(); // system -> light
    expect(env.dataset.theme).toBe("light");
    expect(env.store.get("jf-theme")).toBe("light");
    expect(set).toHaveBeenCalledWith("light");
    cell.choice = "light";
    press();
    expect(env.dataset.theme).toBe("dark");
    expect(env.store.get("jf-theme")).toBe("dark");
    cell.choice = "dark";
    press();
    expect(env.dataset.theme).toBeUndefined();
    expect(env.store.has("jf-theme")).toBe(false);
  });

  it("does not call startViewTransition under reduced motion, and does otherwise", () => {
    const reduced = fakeBrowser(true);
    press();
    expect(reduced.startViewTransition).not.toHaveBeenCalled();
    const normal = fakeBrowser(false);
    press();
    expect(normal.startViewTransition).toHaveBeenCalledTimes(1);
  });
});
