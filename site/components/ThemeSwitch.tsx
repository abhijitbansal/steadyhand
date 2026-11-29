"use client";

import { useEffect, useState, type MouseEvent } from "react";
import { MoonIcon, SunIcon, SystemIcon } from "@/components/case/Icons";
import { changeTheme, nextChoice, readChoice, type ThemeChoice } from "@/lib/theme";

const LABEL: Record<ThemeChoice, string> = { system: "System", light: "Light", dark: "Dark" };

/**
 * One icon button that cycles System, Light, Dark. The three icons sit stacked and morph through CSS (globals.css
 * `.theme-switch`), keyed on <html data-theme> so the right icon shows from the first paint, before this component hydrates.
 * The page itself changes through `changeTheme` (circular reveal from this button, cross-fade, or instant).
 */
export function ThemeSwitch() {
  const [choice, setChoice] = useState<ThemeChoice>("system");
  useEffect(() => {
    try {
      setChoice(readChoice(localStorage));
    } catch {
      // Storage not reachable: the switch starts on System.
    }
  }, []);
  const next = nextChoice(choice);
  const label = `Theme: ${LABEL[choice]}. Click for ${LABEL[next]}`;
  const press = (event: MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    let storage: Storage | null = null;
    try {
      storage = localStorage;
    } catch {
      storage = null;
    }
    changeTheme(
      { doc: document, storage, reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches, viewport: { width: window.innerWidth, height: window.innerHeight } },
      next,
      { x: box.left + box.width / 2, y: box.top + box.height / 2 },
    );
    setChoice(next);
  };
  return (
    <button type="button" className="theme-switch" data-choice={choice} data-testid="theme-switch" aria-label={label} title={label} onClick={press}>
      <SystemIcon />
      <SunIcon />
      <MoonIcon />
    </button>
  );
}
