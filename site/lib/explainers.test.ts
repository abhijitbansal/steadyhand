import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXPLAINERS, explain, lookupExplainer, type Explainer } from "./explainers";
import { entryProblems } from "./testing/explainer-checks";
import { explainIds, jsxTags, staticAttr, tagProblems } from "./testing/jsx-tags";

const SITE = join(import.meta.dirname, "..");
const read = (...parts: string[]) => readFileSync(join(SITE, ...parts), "utf8");

/** The shared views and the hosted page: every source whose Block and Fold tags the drawer must cover. */
function sources(): { file: string; text: string }[] {
  const names = readdirSync(join(SITE, "components", "mc")).filter((name) => name.endsWith(".tsx") && !name.includes(".test."));
  return [...names.map((name) => ({ file: `components/mc/${name}`, text: read("components", "mc", name) })), { file: "app/mc/page.tsx", text: read("app", "mc", "page.tsx") }];
}

const tagsOf = () => sources().flatMap(({ file, text }) => jsxTags(text, ["Block", "Fold"]).map((tag) => ({ file, tag })));

/** The ids written on Block and Fold tags. */
const sectionIds = (): string[] => [...new Set(tagsOf().flatMap(({ tag }) => staticAttr(tag, "id") ?? []))].sort();

/** The ids asked for by `explain("…")` calls (the default text of a shared component, the hosted page's own blocks). */
const askedIds = (): string[] => [...new Set(sources().flatMap(({ text }) => explainIds(text)))].sort();

const GOOD: Explainer = {
  title: "A section",
  what: "A sentence that says what the section lists and how it is ordered on the page.",
  from: "Read from the tracker when the page loads.",
  actions: [{ name: "Open", does: "Opens the job.", never: "Never changes anything." }],
};

describe("explainers: coverage of the shared sections", () => {
  it("finds the sections it is meant to guard (a scan that finds none would pass for nothing)", () => {
    expect(sectionIds()).toEqual([
      "all-jobs", "applied", "case-links", "contacts", "data", "dismissed", "in-progress", "job-detail", "link-activity", "link-analytics", "needs-action", "past", "pipeline", "pursuing", "visits",
    ]);
  });

  it("every Block and Fold tag carries an info= and a literal id", () => {
    const problems = sources().flatMap(({ file, text }) => tagProblems(file, jsxTags(text, ["Block", "Fold"]), { needsId: true }));
    expect(problems).toEqual([]);
  });

  it("every Block and Fold id, and every explain(\"…\") id, has an entry", () => {
    const missing = [...new Set([...sectionIds(), ...askedIds()])].filter((id) => !Object.hasOwn(EXPLAINERS, id));
    expect(missing).toEqual([]);
  });

  it("every entry belongs to a section on the page (no orphan text)", () => {
    const used = new Set([...sectionIds(), ...askedIds()]);
    expect(Object.keys(EXPLAINERS).filter((id) => !used.has(id))).toEqual([]);
  });

  it("every entry is complete and free of gendered pronouns, the word automatically and amounts of money, and each never starts with Never", () => {
    const problems = Object.entries(EXPLAINERS).flatMap(([id, entry]) => entryProblems(id, entry));
    expect(problems).toEqual([]);
  });

  it("the shared text never names the extension or pairing (the hosted page has neither)", () => {
    const hits = Object.entries(EXPLAINERS).filter(([, entry]) => /\b(?:extension|pair\w*)\b/i.test(JSON.stringify(entry))).map(([id]) => id);
    expect(hits).toEqual([]);
  });

  it("the shared text does not speak of the owner view or owner-only data (the texts hold for whoever sees the section)", () => {
    const hits = Object.entries(EXPLAINERS).filter(([, entry]) => /\bowner/i.test(JSON.stringify(entry))).map(([id]) => id);
    expect(hits).toEqual([]);
  });
});

describe("explain()", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns the entry for a known id", () => {
    expect(explain("needs-action")).toBe(EXPLAINERS["needs-action"]);
  });

  it("throws outside production for an id with no entry, so a missing text fails loudly in development", () => {
    expect(() => explain("no-such-section")).toThrow(/no explainer/);
  });

  it("falls back to a plain sentence in production instead of breaking the page (the coverage tests above are the guard)", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(lookupExplainer({}, "x").actions).toEqual([]);
  });
});

describe("entryProblems (the wording guard fires on bad input before it is trusted)", () => {
  it("accepts a good entry", () => {
    expect(entryProblems("good", GOOD)).toEqual([]);
  });

  it.each([
    ["a gendered pronoun", { ...GOOD, what: `${GOOD.what} Jordan reads his mail here.` }, /pronoun/],
    ["the word automatically", { ...GOOD, from: "Read from the tracker and refreshed automatically each hour." }, /automatically/],
    ["an amount of money", { ...GOOD, from: "Read from the tracker, which holds a $200 figure somewhere." }, /money/],
    ["a short what", { ...GOOD, what: "Too short." }, /shorter/],
    ["an action without a does", { ...GOOD, actions: [{ name: "Open", does: " " }] }, /needs a name/],
    ["an empty never", { ...GOOD, actions: [{ name: "Open", does: "Opens it.", never: "" }] }, /empty "never"/],
    ["a never that is not a never sentence", { ...GOOD, actions: [{ name: "Open", does: "Opens it.", never: "Changes nothing." }] }, /starts "Never "/],
  ])("flags %s", (_label, entry, pattern) => {
    expect(entryProblems("bad", entry as Explainer).join("\n")).toMatch(pattern);
  });
});
