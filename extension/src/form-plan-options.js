// form-plan-options.js: what each dropdown of the form offers, read on the confirmed Plan press so that Claude picks a real option instead of guessing
// its wording. Each list is opened once, read and closed again (press.js readOptions, which has no way to press an option). An answer the page changes by itself meanwhile is named.
// A question that is always the applicant's (pay, consents, self-identification) is never opened.

import { isApplicantsOwn } from "./bank-save-actions.js";
import { MAX_PLAN_CONTEXT, MAX_PLAN_OPTION, planOptions } from "./form-plan-flow.js";

const DROPDOWNS = new Set(["react-select", "typeahead"]);
/** Reading stops after this long; the dropdowns left are planned by wording, as they were before. */
export const READ_BUDGET_MS = 20_000;

/**
 * `fields` (the start request's) with the options of every dropdown that lists them. `planned` holds the labels as scanned, which the page script
 * compares with the page. `check` rejects once the applicant has left the page. A list that cannot be read leaves its field as it was.
 * Resolves to { fields, changed, submitStopped }: `changed` names the questions whose answer the page changed by itself while their list was open, and
 * `submitStopped` says the page tried to send the form (it was cancelled; the reading stops there).
 */
export async function withDropdownOptions(page, fields, planned, check, now = Date.now) {
  const labels = new Map(planned.map((field) => [field.id, field.label]));
  const until = now() + READ_BUDGET_MS;
  const out = [];
  const changed = [];
  let submitStopped = false;
  let opened = false;
  try {
    for (const field of fields) {
      const label = labels.get(field.id) ?? field.label;
      if (!DROPDOWNS.has(field.widget) || now() > until || submitStopped || isApplicantsOwn(label) || isApplicantsOwn(field.context)) {
        out.push(field);
        continue;
      }
      await check();
      opened = true;
      const read = await page.readOptions({ id: field.id, label, widget: field.widget }).catch(() => null);
      if (read?.changed === true) changed.push(label);
      submitStopped = read?.submitStopped === true;
      // An option longer than the manager takes would be cut, and a cut text matches no option on the page: such a list is planned by wording.
      const usable = Array.isArray(read?.options) && read.options.length > 0 && read.options.every((text) => text.length <= MAX_PLAN_OPTION);
      const told = read?.told ? { context: [read.told, field.context].filter(Boolean).join(" | ").slice(0, MAX_PLAN_CONTEXT) } : {}; // Male / Female under "Please choose": the manager keeps it the applicant's
      out.push(usable ? { ...field, ...told, options: planOptions(read.options) } : { ...field, ...told });
    }
  } finally {
    if (opened && (await page.settle().catch(() => false)) === true) submitStopped = true; // whatever ended the reading, a late submit is still held
  }
  return { fields: out, changed, submitStopped };
}
