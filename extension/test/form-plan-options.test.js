// form-plan-options.test.js: what the panel does with the options a page lists, and with a page that misbehaves while they are read.
import { describe, expect, it } from "vitest";
import { withDropdownOptions } from "../src/form-plan-options.js";

const drop = (id, label, over = {}) => ({ id, label, widget: "react-select", options: null, context: "", ...over });
const read = (fields, answers, check = async () => {}, late = false) => {
  const asked = [];
  const page = { readOptions: async (field) => { asked.push(field.label); return answers[field.label]; }, settle: async () => { asked.push("settle"); return late; } };
  return withDropdownOptions(page, fields, fields, check).then((out) => ({ ...out, asked }));
};

describe("withDropdownOptions", () => {
  it("adds the options, and never opens a text box or a question that is the applicant's", async () => {
    const fields = [drop("1", "Country"), drop("2", "Gender"), drop("3", "Level", { context: "Expected salary" }), drop("4", "Name", { widget: "text" })];
    const out = await read(fields, { Country: { options: ["Canada", "Peru"], changed: false, submitStopped: false } });
    expect(out.asked).toEqual(["Country", "settle"]);
    expect(out.fields.map((field) => field.options)).toEqual([["Canada", "Peru"], null, null, null]);
    expect(out).toMatchObject({ changed: [], submitStopped: false });
  });

  it("names a question whose answer changed, and goes on", async () => {
    const out = await read([drop("1", "State"), drop("2", "Country")], { State: { options: ["Ohio"], changed: true }, Country: { options: ["Peru"] } });
    expect(out.changed).toEqual(["State"]);
    expect(out.asked).toEqual(["State", "Country", "settle"]);
  });

  it("opens nothing more once the page tried to send the form", async () => {
    const out = await read([drop("1", "State"), drop("2", "Country")], { State: { options: null, submitStopped: true } });
    expect(out.asked).toEqual(["State", "settle"]); // a second submit right after the first is held too
    expect(out.submitStopped).toBe(true);
    expect(out.fields).toHaveLength(2);
  });

  it("says so when the page tried to send the form just after the last list, and does not wait when none was opened", async () => {
    expect((await read([drop("1", "State")], { State: { options: ["Ohio"] } }, undefined, true)).submitStopped).toBe(true);
    expect((await read([drop("1", "Gender")], {})).asked).toEqual([]);
  });

  it("passes on what the options say about a question with a bare label", async () => {
    const out = await read([drop("1", "Please choose", { context: "About you" })], { "Please choose": { options: ["Male", "Female"], told: "Gender" } });
    expect(out.fields[0].context).toBe("Gender | About you");
  });

  it("still holds a late submit when the page moved on while a list was read", async () => {
    const asked = [];
    let checks = 0;
    const page = { readOptions: async () => ({ options: ["Ohio"] }), settle: async () => { asked.push("settle"); return false; } };
    const check = async () => { checks += 1; if (checks === 2) throw new Error("moved on"); };
    const fields = [drop("1", "State"), drop("2", "Country")];
    await expect(withDropdownOptions(page, fields, fields, check)).rejects.toThrow("moved on");
    expect(asked).toEqual(["settle"]);
  });

  it("plans by wording when an option is longer than the manager takes, or the list cannot be read", async () => {
    const out = await read([drop("1", "State"), drop("2", "Country")], { State: { options: ["Ohio", "x".repeat(5000)] } });
    expect(out.fields.map((field) => field.options)).toEqual([null, null]);
  });
});
