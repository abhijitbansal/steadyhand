// @vitest-environment jsdom
// The packaged help page (src/help.html, built by help.js from help-content.js) and the ways the panel opens it. The page is
// text the extension ships: it describes what the code does, so these tests tie it to the panel's own section list and button
// labels, and require that every section says what it never does.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HELP_SECTIONS } from "../src/help-content.js";
import { renderHelp } from "../src/help.js";
import { click, makeEnv } from "./panel-env.js";
import { strip } from "./strip.js";

const SRC = join(import.meta.dirname, "..", "src");
const read = (name) => readFileSync(join(SRC, name), "utf8");
const sourceFiles = readdirSync(SRC).filter((f) => f.endsWith(".js") && f !== "help-content.js");

// panel-app.js keeps its section list in one const; reading it from the source keeps this test from drifting from the panel.
const PANEL_SECTIONS = [...read("panel-app.js").match(/const SECTIONS = \[([^\]]*)\]/)[1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
const EXPECTED_IDS = [...PANEL_SECTIONS, "pairing", "banner"];
const ids = HELP_SECTIONS.map((section) => section.id);

// The help ids the views link to: `info: "<id>"` on a step, and withInfo(heading, "<id>", "<label>") (whitespace folded first, so a call may span lines).
const linkedIds = (code) => [...code.replace(/\s+/g, " ").matchAll(/\binfo:\s*"([a-z]+)"|\bwithInfo\((?:(?!withInfo\().)*?,\s*"([a-z]+)",\s*"[^"]*",?\s*\)/g)].map((m) => m[1] ?? m[2]);

// Every string in the content, flattened, for the word-level checks.
const allText = () => HELP_SECTIONS.flatMap((s) => [s.id, s.title, s.shows, ...s.buttons.flatMap((b) => [b.name, b.does, b.disabledWhen, b.never])]).filter((t) => typeof t === "string");

describe("the help content", () => {
  it("reads the panel's section list (the test would be empty otherwise)", () => {
    expect(PANEL_SECTIONS.length).toBeGreaterThanOrEqual(12);
    expect(PANEL_SECTIONS).toContain("connect");
  });

  it("has one entry for every section of the panel plus pairing and banner, and no other", () => {
    expect([...ids].sort()).toEqual([...EXPECTED_IDS].sort());
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every entry a title, a description and at least one control with a name and what it does", () => {
    for (const section of HELP_SECTIONS) {
      expect(section.title, section.id).toMatch(/\S/);
      expect(section.shows, section.id).toMatch(/\S/);
      expect(section.buttons.length, section.id).toBeGreaterThan(0);
      for (const button of section.buttons) {
        expect(button.name, section.id).toMatch(/\S/);
        expect(button.does, `${section.id}: ${button.name}`).toMatch(/\S/);
      }
    }
  });

  it("states at least one never in every entry, written as a sentence that starts with Never", () => {
    for (const section of HELP_SECTIONS) {
      const nevers = section.buttons.map((b) => b.never).filter((n) => n !== undefined);
      expect(nevers.length, `${section.id} states no never`).toBeGreaterThan(0);
      for (const never of nevers) expect(never, section.id).toMatch(/^Never [a-z]/);
    }
  });

  it("uses no gendered pronoun for the user or anyone else", () => {
    const pronouns = /\b(he|him|his|himself|she|her|hers|herself)\b/i;
    for (const text of allText()) expect(text).not.toMatch(pronouns);
  });

  it("every sentence about the case-study link says it holds only when the case-study site is on (with the site off the link condition is skipped)", () => {
    const sentences = allText().filter((text) => /case-study link/.test(text));
    expect(sentences.length).toBeGreaterThanOrEqual(4);
    for (const text of sentences) expect(text, text).toMatch(/when the case-study site is on|with the site off/i);
    const all = allText().join("\n");
    expect(all).toContain("creates the company's case-study link when the case-study site is on");
    expect(all).toContain("when the case-study site is on, its case-study link is live");
    expect(all).not.toContain("and its case-study link is live (otherwise");
  });

  it("carries no money amount and no answer value", () => {
    for (const text of allText()) expect(text).not.toMatch(/[$£€]\s?\d|\d[\d,.]*\s?(?:k|usd|eur|gbp)\b/i);
  });

  // The call a view uses to build a button with this label.
  const buttonCall = (name) => new RegExp(`\\bbutton\\(\\s*"${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`);

  it("names only controls the panel really has: a button the views build with button(\"<name>\"), or a described control found by its own marker in the source", () => {
    // Controls that are not built by button("<name>", ...): a checkbox label, a link, a table-driven or template-built label, or a field. Each is found by its own text.
    const MARKERS = {
      "Skip the cover letter (resume only)": '"Skip the cover letter (resume only)"',
      "I already submitted this application in the browser": '"I already submitted this application in the browser"',
      "Open in manager": '"Open in manager"',
      "Open Find jobs in manager": '"Open Find jobs in manager"',
      "Check job alert emails": '"Check job alert emails"',
      "Search company job boards": '"Search company job boards"',
      "Search the web for…": '"Search the web for…"',
      "Generate resume and cover letter": 'generate("Generate resume and cover letter"', // view-docs.js builds both Generate buttons through its local generate(label, primary)
      "Generate again": 'generate("Generate again"',
      "Scan page and plan": '? "Rescan page" : "Scan page and plan"', // the label of the scan button before it has run
      "Fill N exact matches": "`Fill ${fillable} exact",
      "Help and info links": '"data-help"',
      "Token field": 'placeholder: "Pairing token"',
      "Application tab rows": '"tab-row"',
      "Job name": '"job-link"',
      "Manager link on a tab row": '"tab-manager-link"',
      "Allow <host>": '`Allow ${frame.host}`', // view-fill.js builds it from the frame's own host
      "Apply with Claude": '"Apply again with Claude" : "Apply with Claude"', // view-apply-run.js: the label changes after a run that ended
      "Use this, Use and remember, Skip": '"Use and remember"', // three buttons of one question
      "Draft answer": '"Draft answer"', // view-answer.js: the label is "Draft answer", or "Draft again" after a failed draft
      "Plan with Claude": '"Plan again" : "Plan with Claude"', // view-form-plan.js: the label is "Plan again" after a failed plan or one that failed its own check
      Answers: 'tab("Answers", "view-answers"', // view-bank.js builds both view tabs through its local tab(label, action, name)
    };
    // Described by their own entry, with no text of their own in the extension: the status line, a button on the manager's page, the banners' shared buttons.
    const NOT_IN_SOURCE = new Set(["Status line", "Pair the extension", "Banner buttons"]);
    const code = sourceFiles.map((f) => strip(read(f))).join("\n");
    const missing = [];
    for (const section of HELP_SECTIONS) {
      for (const { name } of section.buttons) {
        if (NOT_IN_SOURCE.has(name)) continue;
        const found = name in MARKERS ? code.includes(MARKERS[name]) : buttonCall(name).test(code);
        if (!found) missing.push(`${section.id}: ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("the button-name check fires: a name that no button(\"...\") call builds is not found, even when the text is quoted elsewhere", () => {
    const code = strip('button("Real one", "x", fn); el("p", {}, "Fake one")');
    expect(buttonCall("Real one").test(code)).toBe(true);
    expect(buttonCall("Fake one").test(code)).toBe(false);
  });
});

describe("the help page", () => {
  const build = () => {
    document.body.replaceChildren();
    const root = document.createElement("main");
    root.id = "help";
    document.body.append(root);
    renderHelp(root, HELP_SECTIONS);
    return root;
  };

  it("builds in jsdom with an element for every section id, a heading and a table of contents link to each", () => {
    const root = build();
    for (const section of HELP_SECTIONS) {
      const node = root.querySelector(`[id="${section.id}"]`);
      expect(node, section.id).not.toBeNull();
      expect(node.querySelector("h2").textContent).toBe(section.title);
      const link = root.querySelector(`nav a[href="#${section.id}"]`);
      expect(link, section.id).not.toBeNull();
      expect(link.textContent).toBe(section.title);
    }
  });

  it("shows each control's name, what it does, when it is off and what it never does", () => {
    const root = build();
    const text = root.textContent;
    for (const section of HELP_SECTIONS) {
      for (const button of section.buttons) {
        expect(text).toContain(button.name);
        expect(text).toContain(button.does);
        if (button.disabledWhen) expect(text).toContain(button.disabledWhen);
        if (button.never) expect(text).toContain(button.never);
      }
    }
  });

  it("puts text in as text: markup in a string stays literal", () => {
    document.body.replaceChildren();
    const root = document.createElement("main");
    document.body.append(root);
    renderHelp(root, [{ id: "x", title: "<b>T</b>", shows: "<img src=x>", buttons: [{ name: "<i>N</i>", does: "<script>1</script>", never: "Never <u>x</u>" }] }]);
    expect(root.querySelector("b, img, i, script, u")).toBeNull();
    expect(root.textContent).toContain("<b>T</b>");
  });

  it("help.html loads only its own module script: no inline script, handler, style attribute or remote resource", () => {
    const html = read("help.html");
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).toMatch(/<script[^>]*type="module"[^>]*src="help\.js"/);
    expect(html.match(/<script/gi)).toHaveLength(1);
    expect(html).toMatch(/<main[^>]*id="help"/);
  });

  it("help.js makes no network call and keeps nothing in storage", () => {
    const code = strip(read("help.js")) + strip(read("help-content.js"));
    expect(code).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|\bchrome\b|localStorage|sessionStorage/);
  });
});

describe("opening the help page from the panel", () => {
  const helpUrl = (hash = "") => `chrome-extension://test/src/help.html${hash}`;

  it("the header has a Help button that opens the packaged page in a full tab", async () => {
    const env = makeEnv();
    await env.mount();
    const button = env.q("header [data-help]");
    expect(button).not.toBeNull();
    expect(button.textContent).toMatch(/help/i);
    click(button);
    expect(env.chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(env.chrome.tabs.create).toHaveBeenCalledWith({ url: helpUrl() });
  });

  it("each numbered step has an info link that opens help.html at its own section", async () => {
    const env = makeEnv();
    await env.mount();
    const expected = { 1: "job", 2: "docs", 3: "fill", 4: "review", 5: "record" };
    for (const [number, id] of Object.entries(expected)) {
      env.chrome.tabs.create.mockClear();
      const link = env.q(`section.step[data-step="${number}"] [data-help]`);
      expect(link, `step ${number}`).not.toBeNull();
      expect(link.getAttribute("aria-label")).toMatch(/\S/);
      click(link);
      expect(env.chrome.tabs.create).toHaveBeenCalledWith({ url: helpUrl(`#${id}`) });
    }
  });

  it("the info link is outside the step's heading, so the heading still reads as the step title", async () => {
    const env = makeEnv();
    await env.mount();
    for (const section of env.qa("section.step")) {
      expect(section.querySelector("h2 [data-help]")).toBeNull();
      expect(section.querySelector("h2").textContent).toMatch(/^\d[A-Za-z ]+$/);
    }
  });

  it("the linked-id scan reads a withInfo call that spans several lines", () => {
    const code = strip('withInfo(\n  el("h3", {},\n    "Find jobs"),\n  "find",\n  "Find jobs",\n)\nstep(1, "Job", { info: "job" })');
    expect(linkedIds(code).sort()).toEqual(["find", "job"]);
  });

  it("when the help tab cannot be opened (the call rejects), the panel says so and stays as it was", async () => {
    const env = makeEnv();
    await env.mount();
    env.chrome.tabs.create.mockRejectedValueOnce(new Error("no tab"));
    click(env.q("header [data-help]"));
    await vi.waitFor(() => expect(env.q('[data-role="help-failed"]')).not.toBeNull());
    expect(env.q('[data-role="help-failed"]').textContent).toBe("Could not open the help page.");
    expect(env.qa("section.step")).toHaveLength(5);
  });

  it("when the help URL cannot be built (getURL throws), the panel says so too and opens nothing", async () => {
    const env = makeEnv();
    await env.mount();
    env.chrome.runtime.getURL = () => { throw new Error("no runtime"); };
    click(env.q('section.step[data-step="1"] [data-help]'));
    await vi.waitFor(() => expect(env.q('[data-role="help-failed"]')).not.toBeNull());
    expect(env.chrome.tabs.create).not.toHaveBeenCalled();
  });

  it("a successful open shows no notice", async () => {
    const env = makeEnv();
    await env.mount();
    click(env.q("header [data-help]"));
    await Promise.resolve();
    expect(env.q('[data-role="help-failed"]')).toBeNull();
  });

  it("a link to a section that does not exist is never opened", async () => {
    const env = makeEnv();
    await env.mount();
    const odd = document.createElement("a");
    odd.dataset.help = "../../etc";
    env.root.append(odd);
    click(odd);
    expect(env.chrome.tabs.create).not.toHaveBeenCalled();
  });

  it("every help id the views link to has an entry on the page", () => {
    const linked = new Set();
    for (const file of sourceFiles) {
      for (const m of linkedIds(strip(read(file)))) linked.add(m);
    }
    expect(linked.size).toBeGreaterThanOrEqual(8);
    for (const id of linked) expect(ids, id).toContain(id);
  });

  it("adds no permission to open the page (chrome.tabs.create needs none)", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "..", "manifest.json"), "utf8"));
    expect([...manifest.permissions].sort()).toEqual(["activeTab", "downloads", "scripting", "sidePanel", "storage", "tabs"]); // opening the page needs none: downloads is for the Download button
    expect(manifest.web_accessible_resources).toBeUndefined();
  });
});
