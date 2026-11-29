// @vitest-environment jsdom
// What the one-tap record cannot vouch for is said, with numbers, before the tap: answers cut short (sent with read-back
// off), answers that were not saved at all, and the pay and copy-only answers the extension never keeps.
import { describe, expect, it, vi } from "vitest";
import { click } from "./panel-env.js";
import { FORM, banner, filled, looksSubmitted, recordCalls, stored, tap } from "./watch-env.js";

const WITH_ESSAY = FORM.replace("<form>", '<form><label>Anything else <textarea name="essay"></textarea></label>');
const LONG = "a long answer. ".repeat(1700); // 25,500 characters
const MID = `${"word ".repeat(499)}word!`; // 2,500 characters, no trailing space

describe("an answer longer than the saved copy can hold", () => {
  it("is recorded as not read back, counted and named in the banner, while a 2500 character answer is recorded whole", async () => {
    const env = await filled({ html: WITH_ESSAY.replace("</form>", '<label>Notes <textarea name="notes"></textarea></label></form>'), beforeFill: (e) => { e.typeInPage("essay", LONG); e.typeInPage("notes", MID); } });
    const rows = stored(env).recordSnapshots[11].rows;
    expect(rows.find((r) => r.label === "Anything else")).toMatchObject({ shortened: true });
    expect(rows.find((r) => r.label === "Notes")).not.toHaveProperty("shortened");
    await looksSubmitted(env);
    expect(env.q("[data-role=watch-shortened-note]").textContent).toMatch(/cut short.* 1$/);
    expect(env.qa("[data-role=watch-shortened-list] li").map((li) => li.textContent)).toEqual(["Anything else"]);
    tap(env);
    await vi.waitFor(() => expect(recordCalls(env)).toHaveLength(1));
    expect(MID).toHaveLength(2500);
    const byLabel = Object.fromEntries(recordCalls(env)[0].body.fields.map((r) => [r.label, r]));
    expect(byLabel["Anything else"].read_back).toBe(false);
    expect(byLabel["Anything else"]).not.toHaveProperty("shortened");
    expect(byLabel.Notes).toMatchObject({ value: MID, read_back: true });
    await vi.waitFor(() => expect(env.q("[data-role=watch-done]")).not.toBeNull());
    expect(env.q("[data-role=watch-done] [data-role=watch-shortened-note]").textContent).toMatch(/1$/); // the done view says it too
  });
});

describe("a form with several steps", () => {
  it("the banner says, before the tap, that only the last Fill and attach is included", async () => {
    const env = await filled();
    await looksSubmitted(env);
    expect(env.q("[data-role=watch-last-step]").textContent).toBe("Only the answers of the last Fill and attach are included; earlier steps are not.");
    expect(recordCalls(env)).toEqual([]);
  });

  it("a second Fill and attach replaces the first one's answers (the banner's promise is true)", async () => {
    const env = await filled({ html: WITH_ESSAY, beforeFill: (e) => e.typeInPage("essay", "first step answer") });
    expect(stored(env).recordSnapshots[11].rows.some((r) => r.value === "first step answer")).toBe(true);
    env.typeInPage("essay", "second step answer");
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(stored(env).recordSnapshots[11].rows.some((r) => r.value === "second step answer")).toBe(true));
    expect(JSON.stringify(stored(env).recordSnapshots[11])).not.toContain("first step answer");
  });
});

describe("answers that did not fit in the saved copy", () => {
  it("are counted and named in the banner, before the tap and after it", async () => {
    const env = await filled();
    const snapshot = stored(env).recordSnapshots[11];
    await env.session.set({ recordSnapshots: { 11: { ...snapshot, dropped: { count: 120, labels: ["Question 501", "Question 502"] } } } });
    await looksSubmitted(env);
    expect(env.q("[data-role=watch-dropped-note]").textContent).toBe("Not saved at all: 120 answers (too many or too large to keep).");
    expect(env.qa("[data-role=watch-dropped-list] li").map((li) => li.textContent)).toEqual(["Question 501", "Question 502"]);
    tap(env);
    await vi.waitFor(() => expect(env.q("[data-role=watch-done]")).not.toBeNull());
    expect(env.q("[data-role=watch-done] [data-role=watch-dropped-note]").textContent).toContain("120 answers");
  });

  it("one answer is singular, and a snapshot with nothing dropped says nothing about it", async () => {
    const env = await filled();
    const snapshot = stored(env).recordSnapshots[11];
    await env.session.set({ recordSnapshots: { 11: { ...snapshot, dropped: { count: 1, labels: [] } } } });
    await looksSubmitted(env);
    expect(env.q("[data-role=watch-dropped-note]").textContent).toContain("1 answer ");
    expect(env.q("[data-role=watch-dropped-list]")).toBeNull();
    await env.session.set({ recordSnapshots: { 11: snapshot } });
    await vi.waitFor(() => expect(env.q("[data-role=watch-dropped-note]")).toBeNull());
  });

  it("a snapshot with a damaged dropped note shows none", async () => {
    const env = await filled();
    const snapshot = stored(env).recordSnapshots[11];
    for (const bad of [{ count: "many", labels: [] }, { count: -3 }, "x", null]) {
      await env.session.set({ recordSnapshots: { 11: { ...snapshot, dropped: bad } } });
      await looksSubmitted(env);
      expect(env.q("[data-role=watch-dropped-note]")).toBeNull();
    }
    expect(banner(env)).not.toBeNull();
  });
});
