import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_PLAN_LABEL, PLAN_RULE_TEXT, buildInventory, isDraftFinding, planRuleText } from "../src/form-plan-flow.js";

const field = (over = {}) => ({ id: "jf-1", label: "Why this role?", widget: "textarea", required: false, options: null, ...over });
const sent = (over) => buildInventory([field(over)]).body.fields[0];

describe("the inventory's caps the manager and jf hold the request to", () => {
  it("a huge scanned maxLength is clamped to 4000, not forwarded as is: it would refuse the whole form (the cap is 1,000,000), and a text input must stay draftable", () => {
    expect(sent({ maxLength: 2147483647 }).maxLength).toBe(4000);
    expect(sent({ maxLength: 1000001 }).maxLength).toBe(4000);
    expect(sent({ widget: "text", maxLength: 524288 }).maxLength).toBe(4000);
  });

  it("a maxLength above what a draft could ever reach (4000) is sent as 4000; one at or under 4000 stays; a negative or fractional one is dropped", () => {
    expect(sent({ maxLength: 4001 }).maxLength).toBe(4000);
    expect(sent({ maxLength: 4000 }).maxLength).toBe(4000);
    expect(sent({ maxLength: 0 }).maxLength).toBe(0);
    expect(sent({ maxLength: 250 }).maxLength).toBe(250);
    expect(sent({ maxLength: -1 })).not.toHaveProperty("maxLength");
    expect(sent({ maxLength: 2.5 })).not.toHaveProperty("maxLength");
  });

  it("a text cut in the middle of an emoji is not left with half of it (the manager refuses a lone surrogate)", () => {
    const label = `${"a".repeat(MAX_PLAN_LABEL - 1)}\u{1F600} and more`;
    const out = sent({ label }).label;
    expect(out.length).toBeLessThanOrEqual(MAX_PLAN_LABEL);
    expect(out.isWellFormed()).toBe(true);
  });

  it("a lone surrogate the page itself held is made well formed too, in a label, an option and the context", () => {
    const out = buildInventory([field({ widget: "select", label: "Pick \uD83D", options: ["\uDE00 one", "two"], context: "heading \uD83D" })]).body.fields[0];
    for (const text of [out.label, ...out.options, out.context]) expect(text.isWellFormed()).toBe(true);
  });
});

/** The rule names of `jf form-plan check`, read from its source: the panel must have a sentence for each (a drift pin). */
function pythonPlanRules() {
  const source = readFileSync(new URL("../../jobfinder/formplan_check.py", import.meta.url), "utf8");
  const block = source.match(/PLAN_RULES = \(([^)]*)\)/s)?.[1] ?? "";
  return [...block.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
}

describe("the sentences for the plan's own rules", () => {
  it("every rule of jf form-plan check has a plain sentence of its own, with no rule name in it", () => {
    const rules = pythonPlanRules();
    expect(rules.length).toBeGreaterThan(15);
    for (const rule of rules) {
      expect(PLAN_RULE_TEXT[rule], rule).toEqual(expect.any(String));
      expect(planRuleText(rule), rule).not.toContain(rule);
    }
    expect(Object.keys(PLAN_RULE_TEXT).sort()).toEqual([...rules].sort());
  });

  it("a rule the panel does not know gets the general sentence, never its own name", () => {
    expect(planRuleText("rule-from-the-future")).toBe("A row did not pass the plan's check.");
  });

  it("a finding is a draft's only when it is draft-<k>:<rule>; draft-not-allowed is the plan's", () => {
    expect(isDraftFinding({ rule: "draft-3:too-long" })).toBe(true);
    expect(isDraftFinding({ rule: "draft-not-allowed" })).toBe(false);
    expect(isDraftFinding({ rule: "option-not-offered" })).toBe(false);
    expect(isDraftFinding(null)).toBe(false);
  });
});
