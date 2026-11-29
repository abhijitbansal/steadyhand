"use client";

import { useEffect, useId, useRef, type MouseEvent } from "react";
import type { Explainer } from "@/lib/explainers";

/** The slice of a <dialog> the drawer drives, so a test can stand in for it (the unit tests run without a DOM). */
export interface DrawerDialog {
  open: boolean;
  showModal(): void;
  close(): void;
  addEventListener(type: "close", listener: () => void): void;
  removeEventListener(type: "close", listener: () => void): void;
}

/**
 * Opens the dialog as a modal and, whenever it closes (Escape, the Close button, a click on the backdrop), reports it and
 * returns focus to the button that opened it. Returns the cleanup that stops listening and closes a dialog still open.
 * A close event arrives after the task that closed the dialog. Under React StrictMode the effect runs, cleans up and runs again at
 * once, so the first cleanup's close event can land after the second run has shown the dialog again: a close event that finds the
 * dialog open is that stale one, and is ignored.
 */
export function attachDrawer(dialog: DrawerDialog, opener: { focus(): void } | null, onClosed: () => void): () => void {
  const closed = () => {
    if (dialog.open) return;
    onClosed();
    opener?.focus();
  };
  dialog.addEventListener("close", closed);
  if (!dialog.open) dialog.showModal();
  return () => {
    dialog.removeEventListener("close", closed);
    if (dialog.open) dialog.close();
  };
}

/** A click that both started and ended on the dialog box itself, which is the backdrop: the drawer's content fills the box, so a click inside it targets a child. */
export const isBackdropClick = (pressedOnBox: boolean, target: unknown, currentTarget: unknown): boolean => pressedOnBox && target === currentTarget;

/** The drawer's text, as markup only: What this is, Where the data comes from, and Buttons with what each does and never does. */
export function ExplainerContent({ info, titleId, onClose }: { info: Explainer; titleId: string; onClose: () => void }) {
  return (
    <div className="explainer-body">
      <header className="explainer-head">
        <h2 id={titleId}>{info.title}</h2>
        <button type="button" className="explainer-close" onClick={onClose}>Close</button>
      </header>
      <section className="explainer-part">
        <h3>What this is</h3>
        <p>{info.what}</p>
      </section>
      <section className="explainer-part">
        <h3>Where the data comes from</h3>
        <p>{info.from}</p>
      </section>
      <section className="explainer-part">
        <h3>Buttons</h3>
        {info.actions.length === 0 ? (
          <p>This section has no buttons of its own.</p>
        ) : (
          <dl className="explainer-actions">
            {info.actions.map((action) => (
              <div key={action.name}>
                <dt>{action.name}</dt>
                <dd>
                  <p>{action.does}</p>
                  {action.never && <p className="explainer-never">{action.never}</p>}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </div>
  );
}

/** A right-hand drawer: a modal <dialog> that closes on Escape, Close or a click outside it, and gives focus back to `opener`. */
export function ExplainerDrawer({ info, opener, onClosed }: { info: Explainer; opener: { current: { focus(): void } | null }; onClosed: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOnBox = useRef(false);
  const titleId = useId();
  // The latest callback, read when the dialog closes: a parent that re-renders must not close and reopen the drawer.
  const closed = useRef(onClosed);
  useEffect(() => {
    closed.current = onClosed;
  });
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return undefined;
    return attachDrawer(dialog, opener.current, () => closed.current());
  }, [opener]);
  return (
    <dialog
      ref={dialogRef}
      className="explainer-drawer"
      aria-labelledby={titleId}
      onMouseDown={(event: MouseEvent<HTMLDialogElement>) => { pressedOnBox.current = event.target === event.currentTarget; }}
      onClick={(event: MouseEvent<HTMLDialogElement>) => {
        const backdrop = isBackdropClick(pressedOnBox.current, event.target, event.currentTarget);
        pressedOnBox.current = false;
        if (backdrop) event.currentTarget.close();
      }}
    >
      <ExplainerContent info={info} titleId={titleId} onClose={() => dialogRef.current?.close()} />
    </dialog>
  );
}
