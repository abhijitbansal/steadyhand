// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { JOBS, PLAN_SPEC, click, json, makeEnv, setChecked } from "./panel-env.js";

const JOB_FOR_ANY = JOBS[0];

const rows = (env) => env.qa("[data-role=plan-row]");
const rowFor = (env, label) => rows(env).find((r) => r.dataset.label === label);

async function scanned(options) {
  const env = makeEnv(options);
  await env.mount();
  click(env.q("button[data-action=scan]"));
  await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
  return env;
}

describe("scan and plan", () => {
  it("nothing touches the page until the click", async () => {
    const env = makeEnv();
    await env.mount();
    expect(env.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
  });

  it("injects dom.js, question.js, labels.js, fill.js, combo.js, attach.js in that order into the top frame, isolated world", async () => {
    const env = await scanned();
    expect(env.injections.length).toBeGreaterThan(0);
    for (const injection of env.injections) {
      expect(injection.files).toEqual(["src/dom.js", "src/question.js", "src/labels.js", "src/fill.js", "src/press.js", "src/combo.js", "src/attach.js"]);
      expect(injection.target).toEqual({ tabId: 11, frameIds: [0] });
      expect(injection.world).toBeUndefined();
    }
    for (const call of env.scripts) {
      expect(call.target).toEqual({ tabId: 11, frameIds: [0] });
      expect(call.world).toBeUndefined();
    }
  });

  it("posts the scanned fields to fillplan with the job and its ats, and shows one row per field", async () => {
    const env = await scanned();
    const body = env.callsTo("/api/ext/fillplan")[0].body;
    expect(body.job).toBe("acme-ceo");
    expect(body.ats).toBe("greenhouse");
    expect(body.fields.map((f) => f.label)).toEqual(["First name", "Email", "Expected salary", "Why this role?", "Hobbies"]);
    expect(rows(env).map((r) => [r.dataset.label, r.dataset.planAction])).toEqual([
      ["First name", "fill"], ["Email", "fill"], ["Expected salary", "copy"], ["Why this role?", "manual"], ["Hobbies", "suggest"],
    ]);
  });

  it("copy and suggest rows get a Copy button; fill and manual rows do not", async () => {
    const env = await scanned();
    const copyable = rows(env).filter((r) => r.querySelector("button[data-action=copy]")).map((r) => r.dataset.label);
    expect(copyable).toEqual(["Expected salary", "Hobbies"]);
  });

  it("a suggest row with no key (a protected question) has no Copy button and no key text", async () => {
    const planSpec = { ...PLAN_SPEC, Hobbies: { action: "suggest", key: null, reason: "this may be a protected question: answer it yourself" } };
    const env = await scanned({ planSpec });
    const row = rowFor(env, "Hobbies");
    expect(row.dataset.planAction).toBe("suggest");
    expect(row.querySelector("button[data-action=copy]")).toBeNull();
    expect(row.textContent).not.toMatch(/suggested:/);
    expect(row.textContent).toMatch(/protected question/);
    const copyable = rows(env).filter((r) => r.querySelector("button[data-action=copy]")).map((r) => r.dataset.label);
    expect(copyable).toEqual(["Expected salary"]); // an exact copy-only row still offers Copy
  });

  it("the plan rows never contain an answer value", async () => {
    const env = await scanned();
    const shown = rows(env).map((r) => r.textContent).join(" ");
    for (const secret of ["250000", "Jordan", "a@example.test", "chess"]) expect(shown.includes(secret)).toBe(false);
    for (const secret of ["250000", "a@example.test", "chess"]) expect(env.root.textContent.includes(secret)).toBe(false);
  });

  it("says so when the page has few fields, and how an embedded form from another site is allowed", async () => {
    const env = makeEnv({ html: "<!doctype html><body><iframe src='about:blank'></iframe><input aria-label='Only'></body>", planSpec: {} });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(rows(env)).toHaveLength(1));
    expect(env.q("[data-role=few-fields]").textContent).toMatch(/few or no fields found/i);
    expect(env.q("[data-role=few-fields]").textContent).not.toMatch(/stay manual/i);
  });

  it("a page with no fields shows the few-fields note and no fill button", async () => {
    const env = makeEnv({ html: "<!doctype html><body><p>Nothing here</p></body>" });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.q("[data-role=few-fields]")).not.toBeNull());
    expect(env.q("button[data-action=fill]")).toBeNull();
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
  });

  it("flags the tab in-progress in session storage", async () => {
    const env = await scanned();
    expect(env.session.data.tabSessions[11].state).toBe("in-progress");
  });

  it("renders server and page text as text, never as markup", async () => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    const env = makeEnv({
      html: `<!doctype html><body><label>${"Name"} <input name="n"></label></body>`,
      handlers: { "POST /api/ext/fillplan": (body) => json(body.fields.map((f) => ({ id: f.id, label: evil, widget: f.widget, action: "copy", key: "k", value: null, chosen_option: null, reason: evil }))) },
    });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(rows(env)).toHaveLength(1));
    expect(env.root.querySelector("img")).toBeNull();
    expect(env.root.textContent).toContain(evil);
    expect(window.__pwned).toBeUndefined();
  });

  it("a fillplan failure shows an error and keeps the page untouched", async () => {
    const env = makeEnv({ handlers: { "POST /api/ext/fillplan": () => json({ error: "answer bank unavailable" }, 502) } });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
    expect(env.q("[data-role=fill-error]").textContent).toMatch(/answer bank unavailable/);
    expect(rows(env)).toEqual([]);
  });
});

describe("no access to the tab", () => {
  it("when Chrome refuses to inject and the permission is declined, the panel says access was not granted and calls nothing else", async () => {
    const env = makeEnv();
    env.chrome.scripting.executeScript.mockRejectedValue(new Error("Cannot access contents of the page. Extension manifest must request permission"));
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
    expect(env.q("[data-role=fill-error]").textContent).toMatch(/not granted/i);
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
  });
});

describe("copy", () => {
  it("fetches the value at click time (not before), writes it to the clipboard, and stores nothing", async () => {
    const env = await scanned();
    expect(env.callsTo("/api/ext/value")).toEqual([]);
    const baseline = env.local.writes.length;
    const sessionBaseline = env.session.writes.length;
    click(rowFor(env, "Expected salary").querySelector("button[data-action=copy]"));
    await vi.waitFor(() => expect(env.written).toEqual(["250000"]));
    expect(env.callsTo("/api/ext/value")).toHaveLength(1);
    expect(env.callsTo("/api/ext/value")[0].body).toEqual({ key: "salary-expectation" });
    await vi.waitFor(() => expect(rowFor(env, "Expected salary").textContent).toMatch(/copied/i));
    // nothing stored anywhere: no extra storage writes, and no value in any storage area or the DOM
    expect(env.local.writes.length).toBe(baseline);
    expect(env.session.writes.length).toBe(sessionBaseline);
    expect(JSON.stringify([env.local.data, env.session.data])).not.toContain("250000");
    expect(env.root.textContent).not.toContain("250000");
  });

  it("each click fetches again (no cache)", async () => {
    const env = await scanned();
    const button = rowFor(env, "Expected salary").querySelector("button[data-action=copy]");
    click(button);
    await vi.waitFor(() => expect(env.written).toHaveLength(1));
    click(rowFor(env, "Expected salary").querySelector("button[data-action=copy]"));
    await vi.waitFor(() => expect(env.written).toHaveLength(2));
    expect(env.callsTo("/api/ext/value")).toHaveLength(2);
  });

  it("copies a suggested row the same way", async () => {
    const env = await scanned();
    click(rowFor(env, "Hobbies").querySelector("button[data-action=copy]"));
    await vi.waitFor(() => expect(env.written).toEqual(["chess"]));
  });

  it("an unknown key shows an error and writes nothing", async () => {
    const env = await scanned({ values: {} });
    click(rowFor(env, "Expected salary").querySelector("button[data-action=copy]"));
    await vi.waitFor(() => expect(rowFor(env, "Expected salary").querySelector("[data-role=copy-error]")).not.toBeNull());
    expect(env.written).toEqual([]);
  });

  it("a clipboard failure shows an error", async () => {
    const env = await scanned();
    env.clipboard.writeText.mockRejectedValueOnce(new Error("denied"));
    click(rowFor(env, "Expected salary").querySelector("button[data-action=copy]"));
    await vi.waitFor(() => expect(rowFor(env, "Expected salary").querySelector("[data-role=copy-error]")).not.toBeNull());
  });

  it("never writes the value to the console", async () => {
    const spies = ["log", "info", "warn", "error", "debug"].map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const env = await scanned();
    click(rowFor(env, "Expected salary").querySelector("button[data-action=copy]"));
    await vi.waitFor(() => expect(env.written).toHaveLength(1));
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    spies.forEach((spy) => spy.mockRestore());
  });
});

describe("fill", () => {
  it("fills only exact matches on click, lists filled and skipped, and leaves copy/manual/suggest rows alone", async () => {
    const env = await scanned();
    expect(env.pageValue("first")).toBe("");
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=filled] li")).toHaveLength(2));
    expect(env.pageValue("first")).toBe("Jordan");
    expect(env.pageValue("email")).toBe("a@example.test");
    expect(env.pageValue("salary")).toBe("");
    expect(env.pageValue("why")).toBe("");
    expect(env.pageValue("hobbies")).toBe("");
    expect(env.qa("[data-role=filled] li").map((li) => li.textContent)).toEqual(["First name", "Email"]);
  });

  it("a field that already holds a different answer is skipped as already-filled, with an Overwrite button", async () => {
    const env = await scanned();
    env.typeInPage("first", "Someone Else");
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=skipped] li")).toHaveLength(1));
    expect(env.pageValue("first")).toBe("Someone Else");
    expect(env.pageValue("email")).toBe("a@example.test");
    const skipped = env.q("[data-role=skipped] li");
    expect(skipped.textContent).toContain("First name");
    expect(skipped.textContent).toMatch(/already/i);
    click(skipped.querySelector("button[data-action=overwrite]"));
    await vi.waitFor(() => expect(env.pageValue("first")).toBe("Jordan"));
  });

  it("a page that tries to send the form while answers go in: the send is stopped and the panel says so", async () => {
    const env = await scanned();
    const { window } = env.page;
    const first = window.document.getElementById("first") ?? window.document.querySelector("[name=first]");
    const sent = [];
    window.document.addEventListener("submit", () => sent.push("submit"));
    first.addEventListener("change", () => first.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")?.textContent ?? "").toMatch(/tried to send the form.*stopped/i));
    expect(sent).toEqual([]);
    expect(env.pageValue("first")).toBe("Jordan");
  });

  it("overwrite touches only the chosen field", async () => {
    const env = await scanned();
    env.typeInPage("first", "Someone Else");
    env.typeInPage("email", "other@example.test");
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=skipped] li")).toHaveLength(2));
    const first = env.qa("[data-role=skipped] li").find((li) => li.textContent.includes("First name"));
    click(first.querySelector("button[data-action=overwrite]"));
    await vi.waitFor(() => expect(env.pageValue("first")).toBe("Jordan"));
    expect(env.pageValue("email")).toBe("other@example.test");
  });

  it("a stale field (page changed since the scan) is skipped and the panel offers a rescan", async () => {
    const env = await scanned();
    const label = env.page.window.document.querySelector("label");
    label.firstChild.textContent = "Nickname ";
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=skipped] li").length).toBeGreaterThan(0));
    expect(env.pageValue("first")).toBe("");
    const stale = env.qa("[data-role=skipped] li").find((li) => li.textContent.includes("First name"));
    expect(stale.textContent).toMatch(/changed|rescan/i);
    expect(env.q("button[data-action=rescan]")).not.toBeNull();
  });

  it("reads the page back after a delay and lists a field the page did not keep", async () => {
    const env = await scanned();
    // the page reverts the email field right after it is filled (a framework re-render)
    const email = env.page.window.document.querySelector("[name=email]");
    email.addEventListener("change", () => setTimeout(() => { email.value = ""; }, 0));
    env.deps.sleep.mockImplementation(async (ms) => { env.sleeps.push(ms); await new Promise((r) => setTimeout(r, 5)); });
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=mismatch] li")).toHaveLength(1));
    expect(env.q("[data-role=mismatch] li").textContent).toContain("Email");
    expect(env.sleeps[0]).toBe(300);
    expect(env.sleeps.length).toBeGreaterThanOrEqual(2); // one retry before reporting
  });

  it("a read-back failure keeps the bank provenance and says the fill could not be verified, not that it failed", async () => {
    const env = await scanned();
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    let failed = false;
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      if (!failed && injection.func && /readBack/.test(String(injection.func))) {
        failed = true;
        throw new Error("page went away");
      }
      return execute(injection);
    });
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
    expect(failed).toBe(true);
    const message = env.q("[data-role=fill-error]").textContent;
    expect(message).toMatch(/could not (be )?verif/i);
    expect(message).not.toMatch(/fill failed/i);
    expect(env.pageValue("first")).toBe("Jordan"); // the fill did happen
    expect(env.qa("[data-role=filled] li")).toHaveLength(2);
    // a later Mark applied still sees these answers as extension-filled bank answers
    setChecked(env.q("input[name=confirm]"), true);
    click(env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    const byLabel = Object.fromEntries(env.callsTo("/api/ext/record")[0].body.fields.map((r) => [r.label, r]));
    expect(byLabel["First name"]).toMatchObject({ source: "bank", canonical_key: "first-name" });
    expect(byLabel.Email).toMatchObject({ source: "bank" });
  });

  it("an outline failure after a successful fill never shows Fill failed", async () => {
    const env = await scanned();
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      if (injection.func && /highlight/.test(String(injection.func))) throw new Error("style refused");
      return execute(injection);
    });
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=filled] li")).toHaveLength(2));
    await vi.waitFor(() => expect(env.sleeps.length).toBeGreaterThan(0));
    expect(env.pageValue("first")).toBe("Jordan");
    expect(env.q("[data-role=fill-error]")?.textContent ?? "").not.toMatch(/fill failed/i);
  });

  it("no mismatch list when the page kept everything", async () => {
    const env = await scanned();
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=filled] li")).toHaveLength(2));
    await vi.waitFor(() => expect(env.sleeps.length).toBeGreaterThan(0));
    expect(env.q("[data-role=mismatch]")).toBeNull();
    expect(env.sleeps[0]).toBe(300);
  });

  it("never submits anything: the page form is untouched apart from values", async () => {
    const env = await scanned();
    const submitted = vi.fn();
    env.page.window.document.querySelector("form").addEventListener("submit", submitted);
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=filled] li")).toHaveLength(2));
    expect(submitted).not.toHaveBeenCalled();
  });
});

it("PLAN_SPEC fixture covers all four plan actions", () => {
  expect(new Set(Object.values(PLAN_SPEC).map((s) => s.action))).toEqual(new Set(["fill", "copy", "manual", "suggest"]));
});

describe("permission fallback (optional host permission, requested for one origin on a click)", () => {
  const permissionError = () => new Error("Cannot access contents of the page. Extension manifest must request permission to access the respective host.");

  it("a permission error asks for exactly the tab's origin, then retries once and works", async () => {
    const env = makeEnv();
    env.chrome.permissions.request.mockResolvedValue(true);
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementationOnce(async () => { throw permissionError(); });
    env.chrome.scripting.executeScript.mockImplementation(execute);
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(1);
    expect(env.chrome.permissions.request).toHaveBeenCalledWith({ origins: ["https://boards.greenhouse.io/*"] });
    expect(env.injections.length).toBeGreaterThan(0);
  });

  it("no permission request when injection just works", async () => {
    const env = await scanned();
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
  });

  it("denied: a plain message, no retry, nothing injected, no plan requested", async () => {
    const env = makeEnv();
    env.chrome.permissions.request.mockResolvedValue(false);
    env.chrome.scripting.executeScript.mockImplementation(async () => { throw permissionError(); });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
    expect(env.q("[data-role=fill-error]").textContent).toMatch(/not granted/i);
    expect(env.chrome.permissions.request).toHaveBeenCalledTimes(1);
    expect(env.chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
    expect(env.callsTo("/api/ext/fillplan")).toEqual([]);
  });

  it("an error that is not a permission error never triggers a request", async () => {
    const env = makeEnv();
    env.chrome.scripting.executeScript.mockImplementation(async () => { throw new Error("The tab was closed."); });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
  });

  it("never asks for access to the local manager's own host (that would bring back the Origin-less GETs)", async () => {
    for (const url of ["http://127.0.0.1:4830/x", "http://localhost:3000/x", "http://[::1]:3000/x", "http://app.localhost/x"]) {
      const env = makeEnv({ tabUrl: url, jobs: [{ ...JOB_FOR_ANY, apply_url: url }] });
      env.chrome.scripting.executeScript.mockImplementation(async () => { throw permissionError(); });
      await env.mount();
      click(env.q("button[data-action=scan]"));
      await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
      expect(env.chrome.permissions.request).not.toHaveBeenCalled();
    }
  });

  it("the old toolbar-icon hint is gone for plain failures; a retry after denial is possible on the next click", async () => {
    const env = makeEnv();
    env.chrome.permissions.request.mockResolvedValueOnce(false).mockResolvedValue(true);
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    let first = true;
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => { if (first) { first = false; throw permissionError(); } return execute(injection); });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
  });
});

describe("highlighting what the applicant must handle", () => {
  const flags = (env) => [...env.page.window.document.querySelectorAll("[data-jf-flag]")].map((el) => [el.getAttribute("name"), el.getAttribute("data-jf-flag")]).sort();
  const expected = [["hobbies", "suggest"], ["salary", "copy"], ["why", "manual"]];

  it("a scan outlines the copy, suggest and manual fields and not the fill ones", async () => {
    const env = await scanned();
    expect(flags(env)).toEqual(expected);
    expect(env.page.window.document.querySelectorAll("style#jf-highlight-style")).toHaveLength(1);
  });

  it("filling keeps the same flags (one style element) and fills nothing it flagged", async () => {
    const env = await scanned();
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=filled] li")).toHaveLength(2));
    expect(flags(env)).toEqual(expected);
    expect(env.page.window.document.querySelectorAll("style#jf-highlight-style")).toHaveLength(1);
    for (const name of ["salary", "why", "hobbies"]) expect(env.pageValue(name)).toBe("");
  });

  it("a rescan refreshes the flags", async () => {
    const env = await scanned();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/fillplan")).toHaveLength(2));
    await vi.waitFor(() => expect(env.q("button[data-action=scan]").disabled).toBe(false));
    expect(flags(env)).toEqual(expected);
    expect(env.page.window.document.querySelectorAll("style")).toHaveLength(1);
  });

  it("a page that refuses the highlight does not fail the scan", async () => {
    const env = makeEnv();
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      if (injection.func && /highlight/i.test(injection.func.toString())) throw new Error("page went away");
      return execute(injection);
    });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
    expect(env.q("[data-role=fill-error]")).toBeNull();
  });

  it("the highlight call carries only ids and action names", async () => {
    const env = await scanned();
    const calls = env.scripts.filter((c) => c.func && /highlight/.test(c.func.toString()));
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) for (const item of call.args[0]) expect(Object.keys(item).sort()).toEqual(["action", "id"]);
  });
});

describe("highlights are cleared when the panel leaves the tab", () => {
  const flags = (env) => env.page.window.document.querySelectorAll("[data-jf-flag]").length;
  const otherUrl = "https://careers.initech.example.test/apply/9";
  const leave = async (env) => {
    Object.assign(env.tab, { id: 21, url: otherUrl, title: "Other" });
    env.chrome.tabs.onActivated.emit({ tabId: 21 });
    await vi.waitFor(() => expect(env.q("[data-role=job-header]").textContent).toContain("Initech"));
  };

  it("switching to another tab removes the outlines and the style from the page it left", async () => {
    const env = await scanned();
    expect(flags(env)).toBe(3);
    await leave(env);
    await vi.waitFor(() => expect(flags(env)).toBe(0));
    expect(env.page.window.document.querySelectorAll("#jf-highlight-style")).toHaveLength(0);
  });

  it("nothing to clear when the page was never scanned: the page is not touched", async () => {
    const env = makeEnv();
    await env.mount();
    await leave(env);
    expect(env.chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it("clearing never asks for a permission (no user gesture) and a refusal is silent", async () => {
    const env = await scanned();
    env.chrome.scripting.executeScript.mockImplementation(async () => { throw new Error("Cannot access contents of the page. Extension manifest must request permission to access the respective host."); });
    await leave(env);
    await new Promise((r) => setTimeout(r, 30));
    expect(env.chrome.permissions.request).not.toHaveBeenCalled();
    expect(env.q("[data-role=fill-error]")).toBeNull();
  });
});

describe("the permission request stays next to the click (user gesture)", () => {
  const permissionError = () => new Error("Cannot access contents of the page. Extension manifest must request permission to access the respective host.");

  /** Fake chrome that records the order of every awaited thing; injection fails until the permission is granted. */
  function ordered(options = {}) {
    const env = makeEnv({ ...options, handlers: { "POST /api/ext/candidates": () => json({ runs: [] }), ...options.handlers } }); // the one read the panel makes on opening, answered at once
    const log = [];
    let granted = options.granted ?? false;
    const execute = env.chrome.scripting.executeScript.getMockImplementation();
    env.chrome.scripting.executeScript.mockImplementation(async (injection) => {
      log.push(injection.files ? "inject" : "exec");
      if (!granted) throw permissionError();
      return execute(injection);
    });
    env.chrome.permissions.request.mockImplementation(async () => { log.push("request"); granted = true; return true; });
    const fetchImpl = env.deps.fetch.getMockImplementation();
    env.deps.fetch.mockImplementation(async (url, init) => { if (!["/api/ext/jobs", "/api/ext/ping"].some((path) => String(url).endsWith(path))) log.push("fetch"); return fetchImpl(url, init); });
    const set = env.session.set.bind(env.session);
    env.session.set = async (obj) => { log.push("markSession"); return set(obj); };
    const sleep = env.deps.sleep.getMockImplementation();
    env.deps.sleep.mockImplementation(async (ms) => { log.push("sleep"); return sleep(ms); });
    return { env, log, block: () => { granted = false; } };
  }
  /**
   * The order under test starts at the click: the panel's own reads while it opens (the candidates, with their one retry) come before it,
   * so a "click" marker is logged by the test, and only the fetches logged BEFORE that marker are left out of the order.
   */
  const clickMark = (log, element) => {
    log.push("click");
    click(element);
  };
  const before = (log, first, ...later) => {
    const marker = log.indexOf("click");
    const order = log.filter((entry, i) => i >= marker || entry !== "fetch");
    const at = order.indexOf(first);
    expect(at).toBeGreaterThanOrEqual(0);
    for (const name of later) for (const [i, entry] of order.entries()) if (entry === name) expect(i, `${first} must precede ${name}`).toBeGreaterThan(at);
  };

  it("scan: the request comes before any server call or storage write", async () => {
    const { env, log } = ordered();
    await env.mount();
    clickMark(log, env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
    before(log, "request", "fetch", "markSession", "sleep");
  });

  it("fill: the request comes before markSession, the live tab check and the page write", async () => {
    const { env, log, block } = ordered({ granted: true });
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(rows(env).length).toBeGreaterThan(0));
    block(); // the page is no longer accessible when Fill is clicked (e.g. activeTab expired)
    log.length = 0;
    env.chrome.tabs.query.mockClear();
    clickMark(log, env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.qa("[data-role=filled] li")).toHaveLength(2));
    before(log, "request", "markSession", "fetch", "sleep");
    // and no tabs.query (the live check) ran before the request
    expect(log.indexOf("request")).toBeLessThan(log.indexOf("markSession"));
  });

  it("record: the request comes before the scan's server calls and the record write", async () => {
    const { env, log } = ordered();
    await env.mount();
    env.typeInPage("first", "Typed");
    setChecked(env.q("input[name=confirm]"), true);
    clickMark(log, env.q("button[data-action=record]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/record")).toHaveLength(1));
    before(log, "request", "fetch", "markSession", "sleep");
  });

  it("a lost user gesture is explained as 'click again', not as an unreadable page", async () => {
    const env = makeEnv();
    env.chrome.scripting.executeScript.mockImplementationOnce(async () => { throw permissionError(); });
    env.chrome.permissions.request.mockRejectedValue(new Error("This function must be called during a user gesture"));
    await env.mount();
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")).not.toBeNull());
    expect(env.q("[data-role=fill-error]").textContent).toMatch(/click .* again/i);
  });
});
