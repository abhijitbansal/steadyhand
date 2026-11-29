import local from "../content/explainers.json";
import { EXPLAINERS as SHARED, lookupExplainer, type Explainer, type ExplainerMap } from "@/lib/explainers";

export type { Explainer };

/**
 * The shared sections, then the manager's own over them. A shared id that the manager extends (Dismiss under Needs action, the
 * job page links) is written again in local/content/explainers.json, so the manager's text wins and the hosted text stays true to /mc.
 * Local-only sections (queue, bank, find, doctor, commit ...) live only here, so nothing local reaches the hosted bundle.
 */
export const EXPLAINERS: ExplainerMap = { ...SHARED, ...(local as unknown as ExplainerMap) };

export const explain = (id: string): Explainer => lookupExplainer(EXPLAINERS, id);
