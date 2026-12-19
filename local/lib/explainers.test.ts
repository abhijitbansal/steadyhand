import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import shared from "@/content/explainers.json";
import { entryProblems } from "@/lib/testing/explainer-checks";
import { explainIds, jsxTags, staticAttr, tagProblems } from "@/lib/testing/jsx-tags";
import local from "../content/explainers.json";
import { EXPLAINERS, explain } from "./explainers";

const LOCAL = join(import.meta.dirname, "..");
const SITE = join(LOCAL, "..", "site");

function files(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "node_modules" || name === ".next") return [];
    if (statSync(full).isDirectory()) return files(full, keep);
    return keep(name) ? [full] : [];
  });
}

const isSource = (name: string) => name.endsWith(".tsx") && !name.includes(".test.");
const pages = files(join(LOCAL, "app"), (name) => name === "page.tsx");
const components = files(join(LOCAL, "components"), isSource);
const sources = [...pages, ...components].map((path) => ({ path, text: readFileSync(path, "utf8") }));

/** Ids the manager's own pages and components ask for: a Section's literal id, and every `explain("…")` call. */
function usedIds(): string[] {
  const ids = sources.flatMap(({ text }) => [...jsxTags(text, ["Section"]).flatMap((tag) => staticAttr(tag, "id") ?? []), ...explainIds(text)]);
  return [...new Set(ids)].sort();
}

/** The dashboard's sections come from site/components/mc; the manager writes its own text for each of them. */
function dashboardIds(): string[] {
  const dir = join(SITE, "components", "mc");
  const text = files(dir, isSource).map((path) => readFileSync(path, "utf8"));
  return [...new Set(text.flatMap((t) => jsxTags(t, ["Block", "Fold"]).flatMap((tag) => staticAttr(tag, "id") ?? [])))].sort();
}

describe("explainers: coverage of the manager's sections", () => {
  it("finds the sections it is meant to guard (a scan that finds none would pass for nothing)", () => {
    expect(usedIds()).toEqual(expect.arrayContaining([
      "timeline", "stage", "comments", "history", "application", "overview", "messages", "other-actions", "score", "record", "files",
      "queue", "bank", "pair", "find", "candidates", "ignored", "doctor", "commit", "contacts",
    ]));
    expect(dashboardIds()).toHaveLength(9);
  });

  it("the manager's Pursuing text names Generate and the move to Pursuing it makes", () => {
    const entry = EXPLAINERS["pursuing"];
    expect(entry).toBeDefined();
    const text = JSON.stringify(entry);
    expect(text).toContain("Generate");
    expect(text).toMatch(/scored/i);
    expect(text).toContain("auto: documents started");
  });

  it("every Section and explain() id resolves to an entry", () => {
    const missing = usedIds().filter((id) => !Object.hasOwn(EXPLAINERS, id));
    expect(missing).toEqual([]);
  });

  it("every Section tag carries an info= and a literal id, and every Page tag carries an info=", () => {
    const problems = sources.flatMap(({ path, text }) => [
      ...tagProblems(path, jsxTags(text, ["Section"]), { needsId: true }),
      ...tagProblems(path, jsxTags(text, ["Page"]), { needsId: false }),
    ]);
    expect(problems).toEqual([]);
  });

  it("the dashboard passes the manager's texts to the shared view, and the manager rewrites each of its sections", () => {
    expect(readFileSync(join(LOCAL, "app", "page.tsx"), "utf8")).toContain("explain={explain}");
    const notRewritten = dashboardIds().filter((id) => !Object.hasOwn(local, id));
    expect(notRewritten).toEqual([]);
  });

  it("every entry of the manager's file is used by a page, a component or the dashboard (no orphan text)", () => {
    const wanted = new Set([...usedIds(), ...dashboardIds()]);
    expect(Object.keys(local).filter((id) => !wanted.has(id))).toEqual([]);
  });

  it("an id used only by the manager is not also in the hosted file", () => {
    const dashboard = new Set(dashboardIds());
    const leaked = Object.keys(local).filter((id) => Object.hasOwn(shared, id) && !dashboard.has(id) && id !== "contacts");
    expect(leaked).toEqual([]);
  });

  it("every entry (shared ones included) is complete and free of gendered pronouns, the word automatically and amounts of money", () => {
    const problems = Object.entries(EXPLAINERS).flatMap(([id, entry]) => entryProblems(id, entry));
    expect(problems).toEqual([]);
  });

  it("the sentences about the case-study link, case study files, deploy and Cloudflare are conditional on the site being on", () => {
    const text = (id: string) => JSON.stringify((local as Record<string, unknown>)[id]);
    const timeline = text("timeline");
    expect(timeline).toContain("and the case study and link intro when the case-study site is on");
    expect(timeline).toContain("creates the company's case-study link when the case-study site is on (site_url in profile/owner.yaml)");
    expect(timeline).toContain("With the site off it renders the PDFs only and nothing is published");
    expect(timeline).not.toContain("cover letter, case study, claims and link intro");
    expect(text("tailor-batch")).toContain("a case study when the case-study site is on");
    expect(text("doctor")).toContain("one OK row each when the case-study site is off");
    expect(text("comments")).toContain("When the case-study site is on, after you commit, push and the change is merged and deployed, the hosted dashboard lists the same comments");
  });

  it("explain() returns the manager's text over the shared text for the same id", () => {
    expect(explain("needs-action")).toBe(EXPLAINERS["needs-action"]);
    expect(explain("needs-action")).toBe((local as Record<string, unknown>)["needs-action"]);
  });
});
