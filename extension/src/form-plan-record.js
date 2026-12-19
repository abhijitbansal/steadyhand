// form-plan-record.js: what Mark applied needs to know about a Fill with plan. The record is built from the page as it is (record.js), with a plan
// item for each field the fill typed: the item says where the text came from (`source`, the manager's own word for it) and under which bank key.
// Pure functions, no DOM, no network.
//
// Provenance is kept by field name (record-flow.js fieldKeys with the scanned labels), the way `written` is: Mark applied scans again and ids are
// renumbered by every scan, a name is not. The map never holds more than the items of one fill, in the panel's memory.

import { resolvePlanned } from "./plan-match.js";
import { fieldKeys } from "./record-flow.js";
import { textDigest } from "./record.js";

/**
 * The items a fill typed, by field name: `items` are toFillPlan's items for the scan `fields`, `execRows` the manager's executable rows (their `source`
 * and bank `key`). A row with no item (the page could not take it) is not in the map. Names come from the scanned labels, not from a plan's.
 */
export function plannedByName(items, execRows, fields) {
  const names = fieldKeys([], fields);
  const rows = new Map((Array.isArray(execRows) ? execRows : []).filter((row) => row && typeof row.id === "string").map((row) => [row.id, row]));
  const out = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const name = names.get(item.id);
    const row = rows.get(item.id);
    if (!name || !row) continue;
    // The texts the field was typed with become digests: no answer, draft or bank value stays in the panel after the fill (record.js textDigest).
    const { id, label, value, chosen_option: chosen, option_texts: optionTexts, ...rest } = item;
    const texts = [value, chosen, ...(Array.isArray(optionTexts) ? optionTexts : [])].filter((text) => typeof text === "string" && text.trim() !== "");
    out.set(name, { ...rest, ...(typeof row.key === "string" && row.key !== "" ? { key: row.key } : {}), source: row.source, digests: [...new Set(texts.map(textDigest))] });
  }
  return out;
}

/**
 * `plan` with the items of a planned fill over it, matched to the fields of THIS scan by name. The planned item replaces the plan's whole item for
 * that field (its label is the scanned one, so the name `written` holds is the name the record computes); a planned field the plan has no item for
 * is added. With no planned items the plan is returned as it is.
 */
export function overlayPlanned(plan, planned, fields) {
  const list = Array.isArray(plan) ? plan : [];
  if (!(planned instanceof Map) || planned.size === 0) return list;
  const names = fieldKeys([], fields);
  const scanned = new Map(fields.map((field) => [field.id, field]));
  const seen = new Set();
  const over = (id) => {
    const field = scanned.get(id);
    const hit = field ? planned.get(names.get(id)) : undefined;
    if (!hit) return null;
    seen.add(id);
    return { id, label: field.label, widget: field.widget, ...hit, action: "fill" };
  };
  const merged = list.map((item) => over(item.id) ?? item);
  for (const field of fields) if (!seen.has(field.id) && !list.some((item) => item.id === field.id)) { const added = over(field.id); if (added) merged.push(added); }
  return merged;
}

/**
 * The plan rows that leave an answer to the applicant to copy (action `copy`) as plan items for the page now, so the record snapshot withholds what
 * the applicant pastes there (record.js snapshotRows). A row's field is found by widget and label (plan-match.js) and the item carries the id it has now;
 * a row whose field changed since the plan, is gone or is not unique gives no item.
 */
export function copyItems(planRows, fields, plannedFields) {
  const found = resolvePlanned(fields, plannedFields);
  return (Array.isArray(planRows) ? planRows : []).filter((row) => row && row.action === "copy" && found.has(row.id))
    .map((row) => ({ id: found.get(row.id).id, label: found.get(row.id).label, widget: found.get(row.id).widget, action: "copy", key: typeof row.key === "string" ? row.key : null }));
}
