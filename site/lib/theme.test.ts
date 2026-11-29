import { describe, expect, it, vi } from "vitest";
import { THEME_INIT, THEME_KEY, applyChoice, changeTheme, nextChoice, readChoice, type ThemeDoc } from "./theme";

function fakeDoc(extra: Partial<ThemeDoc> = {}) {
  const props = new Map<string, string>();
  const classes = new Set<string>();
  const doc = {
    documentElement: {
      dataset: {} as Record<string, string | undefined>,
      style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) },
      classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
    },
    ...extra,
  } as unknown as ThemeDoc;
  return { doc, props, classes };
}
const memory = () => {
  const store = new Map<string, string>();
  return { store, storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } };
};

describe("theme choice", () => {
  it("nextChoice cycles system, light, dark", () => {
    expect(nextChoice("system")).toBe("light");
    expect(nextChoice("light")).toBe("dark");
    expect(nextChoice("dark")).toBe("system");
  });

  it("readChoice treats anything but light or dark as system, and a throwing store too", () => {
    const get = (v: string | null) => readChoice({ getItem: () => v });
    expect(get("light")).toBe("light");
    expect(get("dark")).toBe("dark");
    for (const odd of [null, "", "system", "Dark", "auto", "<script>"]) expect(get(odd)).toBe("system");
    expect(readChoice({ getItem: () => { throw new Error("blocked"); } })).toBe("system");
    expect(readChoice(null)).toBe("system");
  });

  it("applyChoice sets data-theme for light and dark and removes it for system", () => {
    const { doc } = fakeDoc();
    applyChoice(doc, "dark");
    expect(doc.documentElement.dataset.theme).toBe("dark");
    applyChoice(doc, "system");
    expect(doc.documentElement.dataset.theme).toBeUndefined();
  });

  it("the pre-paint script reads the shared key and only trusts light or dark", () => {
    expect(THEME_KEY).toBe("jf-theme");
    expect(THEME_INIT).toContain(`localStorage.getItem("jf-theme")`);
    expect(THEME_INIT).toContain(`t==="light"||t==="dark"`);
    expect(THEME_INIT.startsWith("try{")).toBe(true);
  });
});

describe("changeTheme", () => {
  it("stores light and dark, removes the key for system, and survives a store that throws", () => {
    const { storage, store } = memory();
    const { doc } = fakeDoc();
    changeTheme({ doc, storage, reducedMotion: true }, "dark");
    expect(store.get(THEME_KEY)).toBe("dark");
    changeTheme({ doc, storage, reducedMotion: true }, "system");
    expect(store.has(THEME_KEY)).toBe(false);
    const broken = { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("full"); } };
    changeTheme({ doc, storage: broken, reducedMotion: true }, "light");
    expect(doc.documentElement.dataset.theme).toBe("light");
  });

  it("does not call startViewTransition or fade under reduced motion: the change is instant", () => {
    const startViewTransition = vi.fn();
    const { doc, classes } = fakeDoc({ startViewTransition });
    changeTheme({ doc, storage: memory().storage, reducedMotion: true }, "dark", { x: 10, y: 10 });
    expect(startViewTransition).not.toHaveBeenCalled();
    expect(classes.size).toBe(0);
    expect(doc.documentElement.dataset.theme).toBe("dark");
  });

  it("runs the change inside a view transition and gives CSS the reveal origin and radius", async () => {
    let finish: () => void = () => {};
    const startViewTransition = vi.fn((update: () => void) => {
      update();
      return { finished: new Promise<void>((resolve) => { finish = resolve; }) };
    });
    const { doc, props } = fakeDoc({ startViewTransition });
    changeTheme({ doc, storage: memory().storage, reducedMotion: false, viewport: { width: 1000, height: 600 } }, "dark", { x: 900, y: 40 });
    expect(startViewTransition).toHaveBeenCalledTimes(1);
    expect(doc.documentElement.dataset.theme).toBe("dark");
    expect(props.get("--reveal-x")).toBe("900px");
    expect(props.get("--reveal-y")).toBe("40px");
    // the farthest corner from (900, 40) is (0, 600): hypot(900, 560)
    expect(Number.parseFloat(props.get("--reveal-r") ?? "0")).toBeCloseTo(Math.hypot(900, 560), 0);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(props.size).toBe(0);
  });

  it("a second click while the first reveal is still running keeps its origin until the second one finishes", async () => {
    const finishers: (() => void)[] = [];
    const startViewTransition = vi.fn((update: () => void) => {
      update();
      return { finished: new Promise<void>((resolve) => { finishers.push(resolve); }) };
    });
    const { doc, props } = fakeDoc({ startViewTransition });
    const env = { doc, storage: memory().storage, reducedMotion: false, viewport: { width: 1000, height: 600 } };
    changeTheme(env, "light", { x: 100, y: 10 });
    changeTheme(env, "dark", { x: 900, y: 40 });
    finishers[0](); // the skipped first transition settles first
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(props.get("--reveal-x")).toBe("900px"); // the second reveal still needs its origin
    finishers[1]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(props.size).toBe(0);
  });

  it("falls back to a short cross-fade class when there is no view transition support", () => {
    vi.useFakeTimers();
    const { doc, classes } = fakeDoc();
    changeTheme({ doc, storage: memory().storage, reducedMotion: false }, "light");
    expect(doc.documentElement.dataset.theme).toBe("light");
    expect(classes.has("theme-fade")).toBe(true);
    vi.advanceTimersByTime(300);
    expect(classes.has("theme-fade")).toBe(false);
    vi.useRealTimers();
  });
});
