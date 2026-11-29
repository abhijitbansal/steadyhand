import type { Explainer } from "../explainers";

// Shared by the two coverage tests (site/lib/explainers.test.ts, local/lib/explainers.test.ts): what every entry's text must satisfy.

export const MIN_WHAT = 60;
export const MIN_FROM = 30;
const PRONOUNS = /\b(?:he|him|his|she|her|hers)\b/i;
const MONEY = /[$£€]\s?\d|\b\d[\d,]*\s?(?:k|usd|dollars)\b/i;

/** Every text of an entry, in reading order, with a label for failure messages. */
export function textsOf(entry: Explainer): [string, string][] {
  const actions = entry.actions.flatMap((a, i): [string, string][] => {
    const rows: [string, string][] = [[`actions[${i}].name`, a.name], [`actions[${i}].does`, a.does]];
    if (a.never !== undefined) rows.push([`actions[${i}].never`, a.never]);
    return rows;
  });
  return [["title", entry.title], ["what", entry.what], ["from", entry.from], ...actions];
}

/** What is wrong with an entry's shape and wording; an empty list is a good entry. */
export function entryProblems(id: string, entry: Explainer): string[] {
  const problems: string[] = [];
  if (entry.title.trim() === "") problems.push(`${id}: empty title`);
  if (entry.what.length < MIN_WHAT) problems.push(`${id}: "what" is shorter than ${MIN_WHAT} characters`);
  if (entry.from.length < MIN_FROM) problems.push(`${id}: "from" is shorter than ${MIN_FROM} characters`);
  if (!Array.isArray(entry.actions)) return [...problems, `${id}: actions is not a list`];
  entry.actions.forEach((a, i) => {
    if (a.name.trim() === "" || a.does.trim() === "") problems.push(`${id}: actions[${i}] needs a name and a "does"`);
    if (a.never !== undefined && a.never.trim() === "") problems.push(`${id}: actions[${i}] has an empty "never"`);
    else if (a.never !== undefined && !a.never.startsWith("Never ")) problems.push(`${id}: actions[${i}] "never" must be a sentence that starts "Never " (put other notes in "does")`);
  });
  for (const [label, text] of textsOf(entry)) {
    if (PRONOUNS.test(text)) problems.push(`${id}.${label}: gendered pronoun (write "you")`);
    if (/automatically/i.test(text)) problems.push(`${id}.${label}: "automatically" (say what runs it)`);
    if (MONEY.test(text)) problems.push(`${id}.${label}: an amount of money`);
    if (/\s{2,}|^\s|\s$/.test(text)) problems.push(`${id}.${label}: stray whitespace`);
  }
  return problems;
}
