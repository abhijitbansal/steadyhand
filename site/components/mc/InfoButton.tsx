"use client";

import { Component, lazy, Suspense, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Explainer } from "@/lib/explainers";

// The drawer's code loads on the first press, not with every page that carries an info button. A lazy component remembers a failed
// load for good, so a failure makes a fresh one and the next press tries the download again.
const lazyDrawer = () => lazy(() => import("./ExplainerDrawer").then((module) => ({ default: module.ExplainerDrawer })));
let ExplainerDrawer = lazyDrawer();

/** Catches a drawer that could not load (the chunk failed): draws nothing and tells the button to close, so it never sits "expanded" over nothing. */
export class DrawerBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(): void {
    ExplainerDrawer = lazyDrawer();
    this.props.onError();
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * A small "i" button after a section heading. Pressing it opens that section's explanation in a right-hand drawer. The drawer is
 * drawn into <body> only once opened, so it never sits inside a heading, a folded section or a summary, and the page's markup
 * stays what it was until someone asks.
 */
export function InfoButton({ info }: { info: Explainer }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const press = (event: MouseEvent<HTMLButtonElement>) => {
    // Inside a folded section's summary a press would otherwise also open or close the fold.
    event.preventDefault();
    event.stopPropagation();
    setOpen(true);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="info-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`About this section: ${info.title}`}
        title="What is this?"
        data-testid="info-button"
        onClick={press}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
          <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="8" cy="4.9" r="0.95" fill="currentColor" />
          <path d="M8 7.3v4.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      {open && createPortal(
        <DrawerBoundary onError={() => setOpen(false)}>
          <Suspense fallback={null}>
            <ExplainerDrawer info={info} opener={button} onClosed={() => setOpen(false)} />
          </Suspense>
        </DrawerBoundary>,
        document.body,
      )}
    </>
  );
}
