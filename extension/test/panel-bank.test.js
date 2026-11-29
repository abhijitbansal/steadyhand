// @vitest-environment jsdom
// The Answers tab: the question bank's keys, questions and labels (no values), searchable, with Copy per entry that has a stored value.
import { describe, expect, it, vi } from "vitest";
import { BANK_ENTRIES, click, json, makeEnv, setValue } from "./panel-env.js";

async function mounted(options = {}) {
  const env = makeEnv(options);
  env.app = await env.mount();
  return env;
}
const open = async (env) => {
  click(env.q("[data-action=view-answers]"));
  await vi.waitFor(() => expect(env.qa("[data-role=bank-entry]").length + (env.q("[data-role=bank-error]") ? 1 : 0)).toBeGreaterThan(0));
};
const keys = (env) => env.qa("[data-role=bank-entry]").map((row) => row.dataset.key);
const bankCalls = (env) => env.callsTo("/api/ext/bank");

describe("the view switch", () => {
  it("is a tablist with Apply and Answers, Apply selected first, and nothing is requested before Answers is opened", async () => {
    const env = await mounted();
    const list = env.q("[role=tablist]");
    expect(list).not.toBeNull();
    expect(env.qa("[role=tab]").map((tab) => tab.textContent)).toEqual(["Apply", "Answers"]);
    expect(env.q("[data-action=view-apply]").getAttribute("aria-selected")).toBe("true");
    expect(env.q("[data-action=view-answers]").getAttribute("aria-selected")).toBe("false");
    expect(bankCalls(env)).toEqual([]);
    expect(env.q("[data-section=bank]").children).toHaveLength(0);
  });

  it("is not shown until the panel is connected", async () => {
    const env = makeEnv({ paired: false });
    await env.mount();
    expect(env.q("[role=tablist]")).toBeNull();
  });

  it("Answers hides the flow sections and Apply brings them back", async () => {
    const env = await mounted();
    expect(env.q("section.step[data-step='1']")).not.toBeNull();
    await open(env);
    expect(env.qa("section.step").map((s) => s.dataset.step)).toEqual([]);
    expect(env.q("[data-action=view-answers]").getAttribute("aria-selected")).toBe("true");
    click(env.q("[data-action=view-apply]"));
    await vi.waitFor(() => expect(env.q("section.step[data-step='1']")).not.toBeNull());
    expect(env.qa("section.step").map((s) => s.dataset.step)).toEqual(["1", "2", "3", "4", "5"]);
    expect(env.qa("[data-role=bank-entry]")).toHaveLength(0);
  });
});

describe("the bank list", () => {
  it("posts {} to the bank route once and lists every entry's key, question and labels", async () => {
    const env = await mounted();
    await open(env);
    expect(bankCalls(env)).toHaveLength(1);
    expect(bankCalls(env)[0].body).toEqual({});
    expect(keys(env)).toEqual(BANK_ENTRIES.map((e) => e.key));
    for (const entry of BANK_ENTRIES) {
      const text = env.q(`[data-role=bank-entry][data-key="${entry.key}"]`).textContent;
      expect(text).toContain(entry.key);
      expect(text).toContain(entry.question);
      for (const label of entry.labels) expect(text).toContain(label);
    }
  });

  it("opening Answers a second time does not ask the manager again", async () => {
    const env = await mounted();
    await open(env);
    click(env.q("[data-action=view-apply]"));
    click(env.q("[data-action=view-answers]"));
    await vi.waitFor(() => expect(keys(env)).toHaveLength(BANK_ENTRIES.length));
    expect(bankCalls(env)).toHaveLength(1);
  });

  it("typing in the search box keeps the entries whose key, question or a label contains it, whatever the case", async () => {
    const env = await mounted();
    await open(env);
    setValue(env.q("[name=bank-search]"), "EMAIL");
    expect(keys(env)).toEqual(["email"]);
    setValue(env.q("[name=bank-search]"), "interests"); // a label
    expect(keys(env)).toEqual(["hobbies"]);
    setValue(env.q("[name=bank-search]"), "your hobbies"); // the question
    expect(keys(env)).toEqual(["hobbies"]);
    setValue(env.q("[name=bank-search]"), "visa-notes"); // the key
    expect(keys(env)).toEqual(["visa-notes"]);
    setValue(env.q("[name=bank-search]"), "");
    expect(keys(env)).toHaveLength(BANK_ENTRIES.length);
    setValue(env.q("[name=bank-search]"), "zzz");
    expect(keys(env)).toEqual([]);
    expect(env.q("[data-role=bank-none]")).not.toBeNull();
  });

  it("an entry with no stored value has no Copy button; the others have one", async () => {
    const env = await mounted();
    await open(env);
    expect(env.q('[data-role=bank-entry][data-key="visa-notes"] [data-action=copy]')).toBeNull();
    expect(env.q('[data-role=bank-entry][data-key="hobbies"] [data-action=copy]')).not.toBeNull();
  });

  it("a bank that answers with a row that is not the I-1 shape drops that row and shows the rest", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/bank": () => json({ ok: true, entries: [{ key: "email", question: "Email", labels: ["email"], policy: "fill", has_value: true }, { nope: 1 }, "text"] }) } });
    await open(env);
    expect(keys(env)).toEqual(["email"]);
  });

  it("text from the manager goes in as text only", async () => {
    const entry = { key: "x", question: "<img src=x onerror=boom>", labels: ["<b>bold</b>"], policy: "fill", has_value: false };
    const env = await mounted({ handlers: { "POST /api/ext/bank": () => json({ ok: true, entries: [entry] }) } });
    await open(env);
    expect(env.root.querySelector("img, b")).toBeNull();
    expect(env.q("[data-role=bank-entry]").textContent).toContain("<img src=x onerror=boom>");
  });
});

describe("Copy", () => {
  it("posts the one key to the value route, writes it to the clipboard and keeps no value in the panel", async () => {
    const env = await mounted();
    await open(env);
    click(env.q('[data-role=bank-entry][data-key="hobbies"] [data-action=copy]'));
    await vi.waitFor(() => expect(env.written).toEqual(["chess"]));
    expect(env.callsTo("/api/ext/value").map((c) => c.body)).toEqual([{ key: "hobbies" }]);
    expect(JSON.stringify(env.app.state)).not.toContain("chess");
    expect(env.root.textContent).not.toContain("chess");
    await vi.waitFor(() => expect(env.q('[data-role=bank-entry][data-key="hobbies"] [data-role=copy-status]').textContent).toBe("Copied"));
  });

  it("a 404 from the value route says no value is stored and copies nothing", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/value": () => json({ error: "no value stored" }, 404) } });
    await open(env);
    click(env.q('[data-role=bank-entry][data-key="email"] [data-action=copy]'));
    await vi.waitFor(() => expect(env.q('[data-role=bank-entry][data-key="email"] [data-role=copy-error]')).not.toBeNull());
    expect(env.q('[data-role=bank-entry][data-key="email"] [data-role=copy-error]').textContent).toBe("No value is stored for this answer.");
    expect(env.written).toEqual([]);
  });
});

describe("when the bank cannot be read", () => {
  it("a 502 shows The answers could not be loaded., and Answers tries again on the next open", async () => {
    let fail = true;
    const env = await mounted({ handlers: { "POST /api/ext/bank": () => (fail ? json({ error: "answer bank unavailable" }, 502) : json({ ok: true, entries: BANK_ENTRIES })) } });
    await open(env);
    expect(env.q("[data-role=bank-error]").textContent).toBe("The answers could not be loaded.");
    expect(keys(env)).toEqual([]);
    fail = false;
    click(env.q("[data-action=view-apply]"));
    click(env.q("[data-action=view-answers]"));
    await vi.waitFor(() => expect(keys(env)).toHaveLength(BANK_ENTRIES.length));
    expect(bankCalls(env)).toHaveLength(2);
  });

  it("a manager that does not answer shows the same line", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/bank": () => { throw new TypeError("network"); } } });
    await open(env);
    expect(env.q("[data-role=bank-error]").textContent).toBe("The answers could not be loaded.");
  });
});
