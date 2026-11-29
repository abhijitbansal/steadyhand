// @vitest-environment jsdom
// Save to bank (owner request 2026-11-28): a question no bank entry matches ("Fill yourself") offers an answer box; Save sends one
// entry to the manager (POST /api/ext/bank-add, confirm: true), then the page is planned again so the field can fill.
import { describe, expect, it, vi } from "vitest";
import { click, json, makeEnv, setValue } from "./panel-env.js";

const HTML = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <label>Preferred name <input name="preferred"></label>
  <label>Expected salary <input name="salary"></label>
  <label>Social Security Number <input name="ssn"></label>
  <label><input type="checkbox" name="sms"> Text me</label>
  <label>Have you ever been charged with an offense? <input name="charged"></label>
  <label>I consent to Acme storing my data <input name="consent"></label>
  <label>Gender identity <input name="gender"></label>
  <label>Time zone <input name="tz"></label>
</form></body>`;

const rows = (env) => env.qa("[data-role=plan-row]");
const row = (env, label) => rows(env).find((r) => r.dataset.label === label);

async function scanned(options = {}) {
  let saved = false;
  const env = makeEnv({
    html: HTML,
    planSpec: { "First name": { action: "fill", key: "first-name", value: "Jordan" }, "Time zone": { action: "manual", reason: "ambiguous: matches tz-a, tz-b" } },
    handlers: {
      "POST /api/ext/bank-add": () => { saved = true; return json({ ok: true, key: "panel-preferred-name" }); },
      ...(options.handlers ?? {}),
    },
    ...options,
  });
  env.saved = () => saved;
  env.app = await env.mount();
  click(env.q("button[data-action=scan]"));
  await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
  return env;
}

describe("Save to bank on a question the bank has no entry for", () => {
  it("is offered on a Fill yourself text question, and not on pay, sensitive, checkbox or filled rows", async () => {
    const env = await scanned();
    expect(row(env, "Preferred name").querySelector("[data-role=bank-save]")).not.toBeNull();
    const refused = ["First name", "Expected salary", "Social Security Number", "Text me", "Have you ever been charged with an offense?",
      "I consent to Acme storing my data", "Gender identity", "Time zone"]; // filled, pay, sensitive, checkbox, applicant-only, ambiguous
    for (const label of refused) {
      expect(row(env, label)?.querySelector("[data-role=bank-save]") ?? null, label).toBeNull();
    }
  });

  it("sends the label and the typed answer with confirm, says where it went, and plans the page again", async () => {
    const env = await scanned();
    const box = row(env, "Preferred name").querySelector("[data-role=bank-save]");
    setValue(box.querySelector("input[name=bank-answer]"), "Jordan");
    const plansBefore = env.callsTo("/api/ext/fillplan").length;
    click(box.querySelector("button[data-action=bank-save]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/bank-add")).toHaveLength(1));
    expect(env.callsTo("/api/ext/bank-add")[0].body).toEqual({ label: "Preferred name", value: "Jordan", confirm: true });
    await vi.waitFor(() => expect(env.callsTo("/api/ext/fillplan").length).toBe(plansBefore + 1)); // the rescan
    await vi.waitFor(() => expect(env.q("[data-role=bank-save-done]")?.textContent ?? "").toContain("panel-preferred-name"));
  });

  it("an empty answer sends nothing", async () => {
    const env = await scanned();
    const box = row(env, "Preferred name").querySelector("[data-role=bank-save]");
    click(box.querySelector("button[data-action=bank-save]"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(env.callsTo("/api/ext/bank-add")).toEqual([]);
  });

  it("a refusal shows the manager's sentence and keeps what was typed", async () => {
    const env = await scanned({ handlers: { "POST /api/ext/bank-add": () => json({ ok: false, error: "jf did not save this answer." }, 422) } });
    const input = () => row(env, "Preferred name").querySelector("input[name=bank-answer]");
    setValue(input(), "Jordan");
    click(row(env, "Preferred name").querySelector("button[data-action=bank-save]"));
    await vi.waitFor(() => expect(env.q("[data-role=bank-save-error]")?.textContent ?? "").toContain("jf did not save this answer."));
    expect(input().value).toBe("Jordan");
  });

  it("a typed answer survives a redraw of the panel", async () => {
    const env = await scanned();
    setValue(row(env, "Preferred name").querySelector("input[name=bank-answer]"), "Abhi");
    env.app.rerender("review");
    expect(row(env, "Preferred name").querySelector("input[name=bank-answer]").value).toBe("Abhi");
  });
});
