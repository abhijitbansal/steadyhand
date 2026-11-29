"use client";

import { useEffect, useState } from "react";
import { changeTheme, readChoice, type ThemeChoice } from "@/lib/theme";
import { MoonIcon, SunIcon, SystemIcon } from "./Icons";

const CHOICES: { id: ThemeChoice; label: string; icon: React.ReactNode }[] = [
  { id: "system", label: "Match system", icon: <SystemIcon /> },
  { id: "light", label: "Light", icon: <SunIcon /> },
  { id: "dark", label: "Dark", icon: <MoonIcon /> },
];

// Default is the system setting; the choice is a per-viewer convenience kept in localStorage only (lib/theme.ts).
export function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>("system");
  useEffect(() => {
    try {
      setChoice(readChoice(localStorage));
    } catch {}
  }, []);
  const pick = (next: ThemeChoice, from: HTMLElement) => {
    if (next === choice) return;
    let storage: Storage | null = null;
    try {
      storage = localStorage;
    } catch {}
    const box = from.getBoundingClientRect();
    changeTheme(
      { doc: document, storage, reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches, viewport: { width: window.innerWidth, height: window.innerHeight } },
      next,
      { x: box.left + box.width / 2, y: box.top + box.height / 2 },
    );
    setChoice(next);
  };
  return (
    <div className="theme" role="radiogroup" aria-label="Colour theme" style={{ ["--idx" as string]: CHOICES.findIndex((c) => c.id === choice) }}>
      <span className="thumb" aria-hidden="true" />
      {CHOICES.map((c) => (
        <button key={c.id} type="button" role="radio" className="opt" aria-checked={choice === c.id} aria-label={c.label} title={c.label} onClick={(e) => pick(c.id, e.currentTarget)}>
          {c.icon}
        </button>
      ))}
    </div>
  );
}
