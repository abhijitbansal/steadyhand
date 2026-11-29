"use client";

// Fixed text only: a failed `jf` run must never put its error output on the page.
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="mc" id="main">
      <h1>Could not load the tracker</h1>
      <p>The data command did not finish. Check the terminal where <code>jf local</code> is running, then try again.</p>
      <p><button type="button" onClick={reset}>Try again</button></p>
    </main>
  );
}
