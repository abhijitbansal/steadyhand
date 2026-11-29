// bank-actions.js: the Answers tab. A switch between the Apply flow and the question bank, and the bank's list. The manager
// answers with each entry's key, question, labels, policy and whether a value is stored, never a value and never the pay entry;
// Copy (view-bank.js, through copyAnswer in fill-actions.js) fetches one value at the click and keeps none of it.

export const BANK_FAILED = "The answers could not be loaded.";
const POLICIES = new Set(["fill", "always-ask", "never-fill", "fill-if-preauthorised"]);
const text = (value) => (typeof value === "string" ? value : "");

export const emptyBankState = () => ({ entries: [], query: "", error: "", loaded: false, busy: false });

/** One listed entry in its full shape, or null for anything that is not one (the manager's rows are data, not trusted markup or shape). */
export function bankEntry(row) {
  if (!row || typeof row !== "object" || text(row.key) === "") return null;
  return {
    key: row.key,
    question: text(row.question),
    labels: (Array.isArray(row.labels) ? row.labels : []).filter((label) => typeof label === "string"),
    policy: POLICIES.has(row.policy) ? row.policy : "always-ask",
    has_value: row.has_value === true,
  };
}

/** The entries whose key, question or a label contains every word of the query, in any case. */
export function matchingEntries(entries, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  return entries.filter((entry) => {
    const hay = [entry.key, entry.question, ...entry.labels].join(" ").toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}

export function createBankActions(app) {
  const { state } = app;

  /** Reads the list once per visit that needs it. A failure is one fixed line; opening the tab again tries again. */
  async function bankLoad() {
    const bank = state.bank;
    if (bank.busy || !app.client) return;
    Object.assign(bank, { busy: true, error: "" });
    app.rerender("bank");
    try {
      bank.entries = (await app.client.bank()).map(bankEntry).filter((entry) => entry !== null);
      bank.loaded = true;
    } catch {
      Object.assign(bank, { entries: [], loaded: false, error: BANK_FAILED });
    } finally {
      bank.busy = false;
      app.rerender("bank");
    }
  }

  /** "apply" shows the flow, "answers" the bank. Opening the bank reads it the first time. */
  function setView(view) {
    if (view !== "apply" && view !== "answers") return;
    state.view = view;
    app.rerender("views");
    if (view === "answers" && !state.bank.loaded) void bankLoad();
  }

  const bankSearch = (query) => { state.bank.query = String(query ?? ""); };

  return { setView, bankLoad, bankSearch };
}
