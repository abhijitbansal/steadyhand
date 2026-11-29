// The colour theme: System, Light or Dark. Shared by the switch on /mc and the local manager (components/ThemeSwitch.tsx)
// and the case-study pages' three-way toggle (components/case/ThemeToggle.tsx). The choice is a per-browser convenience
// kept in localStorage only: "system" stores nothing and leaves data-theme off <html>, so color-scheme follows the OS.

export type ThemeChoice = "system" | "light" | "dark";
export const THEME_KEY = "jf-theme";

// Runs before first paint (inline in the root layouts) so a saved choice never flashes the wrong theme.
export const THEME_INIT = `try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

const ORDER: readonly ThemeChoice[] = ["system", "light", "dark"];
/** How long the fallback cross-fade runs (globals.css `html.theme-fade body`), plus a frame of slack before the class goes. */
export const FADE_MS = 200;
const FADE_CLEANUP_MS = FADE_MS + 40;
// A second click starts a new transition and skips the first; the skipped one still settles, and must not clear the
// reveal origin the newer one is using. Only the latest transition may clear it.
let latestTransition = 0;

export type ThemeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type ViewTransitionLike = { finished: Promise<unknown> };
export type ThemeDoc = {
  documentElement: {
    dataset: Record<string, string | undefined>;
    style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
    classList: { add(name: string): void; remove(name: string): void };
  };
  startViewTransition?: (update: () => void) => ViewTransitionLike;
};

export function nextChoice(choice: ThemeChoice): ThemeChoice {
  return ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length];
}

/** The saved choice; anything but "light" or "dark" (nothing saved, a stale value, a blocked store) is "system". */
export function readChoice(storage: Pick<Storage, "getItem"> | null | undefined): ThemeChoice {
  try {
    const saved = storage?.getItem(THEME_KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

export function applyChoice(doc: Pick<ThemeDoc, "documentElement">, choice: ThemeChoice): void {
  if (choice === "system") delete doc.documentElement.dataset.theme;
  else doc.documentElement.dataset.theme = choice;
}

function storeChoice(storage: Pick<ThemeStorage, "setItem" | "removeItem"> | null, choice: ThemeChoice): void {
  try {
    if (choice === "system") storage?.removeItem(THEME_KEY);
    else storage?.setItem(THEME_KEY, choice);
  } catch {
    // Private window or blocked storage: the choice still applies to this page, it just is not remembered.
  }
}

export interface ThemeEnv {
  doc: ThemeDoc;
  storage: ThemeStorage | null;
  reducedMotion: boolean;
  viewport?: { width: number; height: number };
}

/**
 * Switch the theme and remember it. Motion, in order of preference: a View Transitions circular reveal growing from
 * `origin` (the button's centre; CSS does the animation from the --reveal-* properties), else a short cross-fade of the
 * body colours, and under prefers-reduced-motion no animation at all.
 */
export function changeTheme(env: ThemeEnv, choice: ThemeChoice, origin?: { x: number; y: number }): void {
  const { doc } = env;
  storeChoice(env.storage, choice);
  const commit = () => applyChoice(doc, choice);
  if (env.reducedMotion) return commit();
  const root = doc.documentElement;
  if (typeof doc.startViewTransition === "function") {
    if (origin) {
      const { width, height } = env.viewport ?? { width: 0, height: 0 };
      const radius = Math.hypot(Math.max(origin.x, width - origin.x), Math.max(origin.y, height - origin.y));
      root.style.setProperty("--reveal-x", `${origin.x}px`);
      root.style.setProperty("--reveal-y", `${origin.y}px`);
      root.style.setProperty("--reveal-r", `${radius}px`);
    }
    const mine = ++latestTransition;
    const clear = () => {
      if (mine === latestTransition) ["--reveal-x", "--reveal-y", "--reveal-r"].forEach((name) => root.style.removeProperty(name));
    };
    doc.startViewTransition(commit).finished.then(clear, clear);
    return;
  }
  root.classList.add("theme-fade");
  commit();
  setTimeout(() => root.classList.remove("theme-fade"), FADE_CLEANUP_MS);
}
