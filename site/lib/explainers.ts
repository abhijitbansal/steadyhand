import raw from "../content/explainers.json";

/** One button or control of a section, as the drawer lists it. `never` is what it does not do, when that is worth saying. */
export interface ExplainerAction {
  name: string;
  does: string;
  never?: string;
}

/** What the info drawer shows for one section: what it is, where its data comes from, and what each button does. */
export interface Explainer {
  title: string;
  what: string;
  from: string;
  actions: ExplainerAction[];
}

export type ExplainerMap = Record<string, Explainer>;

/** The shared sections (the dashboard and the hosted owner page). The texts live in site/content/explainers.json, which CI runs through the guard. */
export const EXPLAINERS: ExplainerMap = raw as unknown as ExplainerMap;

/**
 * The entry for `id`. A missing entry throws everywhere except production, where a page must still render; the coverage tests
 * (explainers.test.ts) are the real guard, because they read every call site.
 */
export function lookupExplainer(map: ExplainerMap, id: string): Explainer {
  const found = Object.hasOwn(map, id) ? map[id] : undefined;
  if (found) return found;
  if (process.env.NODE_ENV !== "production") throw new Error(`no explainer for "${id}"`);
  return { title: id, what: "No description is written for this section.", from: "Not described.", actions: [] };
}

export const explain = (id: string): Explainer => lookupExplainer(EXPLAINERS, id);
