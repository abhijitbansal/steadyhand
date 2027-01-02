import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JOB_REF } from "../src/open-job.js";
import { ATS_VENDORS, APPLY_METHODS, COVER_MODES } from "../src/record-flow.js";
import { LINKEDIN_PATTERN } from "./linkedin-hosts.js";
import { strip } from "./strip.js";

const SRC = new URL("../src/", import.meta.url);
const sources = readdirSync(SRC).filter((f) => f.endsWith(".js"));
const text = (name) => readFileSync(new URL(name, SRC), "utf8");

describe("no markup injection or code evaluation anywhere in src", () => {
  it.each([
    ["innerHTML", /\.innerHTML\b|\binnerHTML\s*=/],
    ["outerHTML", /\bouterHTML\b/],
    ["insertAdjacentHTML", /insertAdjacentHTML/],
    ["document.write", /document\s*\.\s*write(ln)?\s*\(/],
    ["eval", /\beval\s*\(/],
    ["new Function", /new\s+Function\b/],
    ["setTimeout with a string", /setTimeout\s*\(\s*["'`]/],
    ["world MAIN", /world\s*:\s*["']MAIN["']/],
    ["srcdoc / createContextualFragment", /srcdoc|createContextualFragment|DOMParser/],
  ])("%s is not used", (_name, pattern) => {
    for (const file of sources) expect(strip(text(file)), file).not.toMatch(pattern);
  });

  it("the guard fires: the pattern list catches a deliberate violation", () => {
    expect(strip("el.innerHTML = label;")).toMatch(/\.innerHTML\b/);
    expect(strip("x.insertAdjacentHTML('beforeend', y)")).toMatch(/insertAdjacentHTML/);
    expect(strip("document.write(a)")).toMatch(/document\s*\.\s*write/);
  });

  it("the panel does not use chrome.storage for anything but settings, bindings and tab flags", () => {
    const allowed = new Set(["settings.js", "bindings.js"]);
    for (const file of sources.filter((f) => !allowed.has(f))) {
      expect(strip(text(file)), file).not.toMatch(/\.storage\b(?!\s*\.\s*(local|session)\b)/);
      expect(strip(text(file)), file).not.toMatch(/localStorage|sessionStorage|indexedDB/);
    }
  });

  it("no source writes to the console", () => {
    for (const file of sources) expect(strip(text(file)), file).not.toMatch(/\bconsole\s*\./);
  });
});

describe("the apply path never clicks, submits or sends a key", () => {
  // Every file that runs in the page or decides what runs there. ui.js and the view-* files add the panel's OWN button
  // listeners, which is why they are not in this list.
  const APPLY_PATH = ["dom.js", "question.js", "labels.js", "fill.js", "press.js", "combo.js", "attach.js", "page.js", "frames.js", "answer-actions.js", "attach-actions.js", "attach-slots.js", "fill-actions.js", "form-plan-actions.js", "form-plan-fill.js", "form-plan-options.js", "form-plan-rows.js", "plan-match.js", "form-plan-record.js", "form-plan-flow.js", "view-form-plan.js", "apply-run-actions.js", "apply-run-answers.js", "apply-run-flow.js", "apply-run-page.js", "apply-run-pay.js", "apply-run-record.js", "view-apply-run.js", "hold-control.js", "record-actions.js", "watch-actions.js", "watch.js", "submission.js"];
  // Event names that mean a person did something: the click family, submit, keys, and every mouse, pointer or touch event.
  const INTERACTIVE = "click|dblclick|auxclick|contextmenu|mouse[a-z]*|pointer[a-z]*|touch[a-z]*|keydown|keyup|keypress|submit|wheel";
  const FORBIDDEN = [
    // Property access in any spelling: a call, .call/.apply, a bare reference, or a bracket with a quoted name.
    ["the click, submit or requestSubmit method (any spelling)", /\.\s*(click|submit|requestSubmit)\b|\[\s*(["'`])(click|submit|requestSubmit)\2\s*\]/],
    ["a mouse, pointer or keyboard event object", /\b(Mouse|Pointer|Keyboard|Touch|Wheel)Event\b/],
    // A string that is exactly one of those event names, wherever it sits: a variable, an array of types, a table.
    ["a string literal naming a click, submit, key, mouse, pointer or touch event", new RegExp(`(["'\`])(?:${INTERACTIVE})\\1`)],
    ["an Enter key", /\bkey\s*:\s*["']Enter["']|keyCode\s*:\s*13/],
    // An event type built at run time cannot be checked: the type argument of an event constructor is a literal or `type`.
    ["an event constructor whose type is neither a string literal nor `type`", /new\s+(?:[\w.]*Event|Ctor)\s*\(\s*(?!["'`]|type\b)/],
    ["a dispatchEvent of something that is not an event built here", /dispatchEvent\s*\(\s*(?!new\s+(?:[\w.]*Event|Ctor)\s*\(|event\s*\))/],
    ["a fire() call whose type is not a plain double-quoted word", /(?<!function\s)\bfire\s*\((?!\s*win\s*,\s*\w+\s*,\s*"[a-z]+"\s*[,)])/],
  ];
  // press.js alone may press, and only an answer option of the planned field or the dropdown that lists them. It is
  // judged by the narrower checks that follow; every other file, combo.js included, by the whole table.
  it.each(FORBIDDEN)("%s appears nowhere in the apply path outside press.js", (_name, pattern) => {
    for (const file of APPLY_PATH.filter((f) => f !== "press.js")) expect(strip(text(file)), file).not.toMatch(pattern);
  });
  describe("press.js: the one place a page is pressed, kept narrow", () => {
    const code = () => strip(text("press.js"));
    const body = (name) => code().split(new RegExp(`function ${name}\\(`))[1].split(/\n  }\n/)[0];
    it("calls click() once, inside press(), and never submit or requestSubmit", () => {
      expect(code().match(/\.\s*click\b/g)).toHaveLength(1);
      expect(body("press")).toMatch(/el\.click\(\);/);
      expect(code()).not.toMatch(/\.\s*(submit|requestSubmit)\b|\[\s*["'`](click|submit|requestSubmit)["'`]\s*\]/);
    });
    it("calls press() in three places only, each behind the refusals", () => {
      expect(code().match(/(?<!function )\bpress\(/g)).toHaveLength(3);
      expect(body("openList")).toMatch(/^[^]*var control = dropdownOf\(doc, item\);\s*if \(!control\) return \[\];[^]*if \(press\(win, control, \[control\], function \(\) \{ return jf\.planTarget\(doc, item\)\.reason; \}\)\) return \[\];/);
      expect(body("dropdownOf")).toMatch(/isLinkedInPage\(doc\)[^]*planTarget\(doc, item\)[^]*unsafe\(target\.els\[0\], target\.els\) \? null/);
      expect(body("pressOption")).toMatch(/isLinkedInPage\(doc\)\) return[^]*action !== "fill"\) return[^]*if \(target\.reason\) return[^]*unsafe\(el, target\.els\);[^]*if \(reason\) return reason;[^]*indexOf\(el\) === -1\) return NOT_AN_OPTION;[^]*return press\(doc\.defaultView, el, target\.els, function \(\) \{\s*return wordsOf\(doc, el\) !== text \? NOT_AN_OPTION : targetFor\(doc, item\)\.reason;\s*\}\);$/);
      expect(body("press")).toMatch(/var reason = unsafe\(el, own, confirmed\) \|\| still\(\);\s*if \(!reason\) el\.click\(\);/); // asked again just before the click
    });
    it("presses a consent or a checkbox only through pressConfirmed, for the wording the applicant confirmed", () => {
      expect(body("pressConfirmed")).toMatch(/^[^]*isLinkedInPage\(doc\)\) return "linkedin";\s*if \(!item \|\| item\.action !== "confirm" \|\| item\.confirmed !== true\) return [^]*var reason = confirmedProblem\(doc, item\);\s*if \(reason\) return reason;[^]*giveConfirmed\(doc, item, value\)/);
      expect(body("confirmedProblem")).toMatch(/jf\.fullQuestion\(doc, item\.id\) === item\.question/);
      expect(body("pressThrough")).toMatch(/var reason = unsafe\(el, own, true\);\s*if \(reason\) return reason;[^]*return press\(doc\.defaultView, el, own, still, true\);$/);
      expect(body("unsafe")).toMatch(/var ownBox = confirmed === true && own\.length === 1 && own\[0\] === el && isCheckbox\(el\);/);
      for (const name of ["giveConfirmed", "pressConfirmed"]) expect(code().match(new RegExp(`(?<!function )\\b${name}\\(`, "g")) ?? [], name).toHaveLength(name === "giveConfirmed" ? 1 : 0);
      for (const name of ["pressOption", "openList", "dropdownOf"]) expect(body(name), name).not.toMatch(/, true\)|pressThrough|confirmed/);
      for (const file of APPLY_PATH) expect(strip(text(file)).match(/\bchooseConfirmed\(/g) ?? [], file).toHaveLength(file === "press.js" ? 1 : 0);
    });
    it("readOptions cannot reach an option: it names neither press() nor pressOption()", () => {
      expect(body("readOptions")).not.toMatch(/\bpress/);
    });
    it("sends one mouse press, the focus events of entering and leaving, and one key: Escape", () => {
      expect(code()).toMatch(/\["pointerdown", "mousedown", "pointerup", "mouseup"\]\.forEach/);
      const events = [...code().matchAll(/new (?:win\.)?(\w+)\((type|"\w+")/g)].map((m) => `${m[1]}:${m[2].replaceAll('"', "")}`);
      expect(events.sort()).toEqual(["Ctor:type", "FocusEvent:focusin", "FocusEvent:focusout", "KeyboardEvent:keydown"]);
      expect(code().match(/dispatchEvent\(/g)).toHaveLength(4);
      expect([...code().matchAll(/\bkey: "(\w+)"/g)].map((m) => m[1])).toEqual(["Escape"]);
    });
    it("names the submit event only to cancel it", () => {
      expect(code().match(/["'`]submit["'`]/g)).toHaveLength(2);
      expect(code()).toMatch(/addEventListener\("submit", stop, true\)[^]*removeEventListener\("submit", stop, true\)/);
    });
  });
  it("hold.js only cancels: it presses nothing, sends no event and writes no answer", () => {
    const code = strip(text("hold.js"));
    expect(code).not.toMatch(/\.\s*(click|submit|requestSubmit|focus|blur|select)\b|[\w)\]]\[\s*["'`](click|submit|requestSubmit)["'`]\s*\]/);
    expect(code).not.toMatch(/dispatchEvent|new\s+[\w.]*Event\b|\.(value|checked|selectedIndex|files)\s*=(?!=)/);
    expect(code).not.toMatch(/addEventListener\(\s*["'`]message|onMessage|postMessage|CustomEvent/); // nothing the page says can open it
    expect(code.match(/preventDefault\(\)/g)).toHaveLength(1);
  });
  it("AGENTS.md says what may be pressed, and what never is", () => {
    const rules = readFileSync(new URL("../../AGENTS.md", import.meta.url), "utf8");
    expect(rules).toContain("It presses only an answer option of a planned field (a radio, a Yes / No button, an option of a dropdown) or the dropdown that lists it, only through `extension/src/press.js`, never Submit, Next, a link or a checkbox. The one exception is a legal answer of the four kinds under Consents that the applicant confirmed in the panel for that form's exact wording: that answer alone, a checkbox included.");
  });
  it("combo.js dispatches one kind of event itself: the input event of typing", () => {
    expect([...strip(text("combo.js")).matchAll(/dispatchEvent\(\s*new win\.(\w+)\("(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`)).toEqual(["Event:input"]);
    expect(strip(text("combo.js")).match(/dispatchEvent\(/g)).toHaveLength(1);
  });
  it("the guard fires: the pattern table catches each deliberate violation", () => {
    const bad = [
      "el.click();", "form.submit();", "f.requestSubmit()", "new KeyboardEvent('keydown')", "el.dispatchEvent(new Event('click'))", "{ key: 'Enter' }",
      "el.click.call(el)", "el.click.apply(el, [])", "const go = el.click;", "el[\"click\"]()", "el['submit']()", "el[`requestSubmit`]()",
      "[\"dragenter\", \"click\", \"drop\"].forEach((type) => zone.dispatchEvent(new Event(type)))",
      "['mousedown', 'mouseup'].forEach(t => x(t))", "const t = \"pointerdown\";", "const types = ['keyup'];", "type: `touchstart`",
      "el.dispatchEvent(new Event(variable))", "el.dispatchEvent(new win.Event(kind, { bubbles: true }))", "new Ctor(name)",
      "el.dispatchEvent(makeEvent())", "el.dispatchEvent(evt)", "fire(win, el, kind)", "fire(win, el, 'cl' + 'ick')", "fire(win, el, \"cl\" + \"ick\")",
      "new WheelEvent('x')",
    ];
    for (const code of bad) expect(FORBIDDEN.some(([, pattern]) => pattern.test(strip(code))), code).toBe(true);
  });
  it("the guard stays quiet for the shapes the page scripts really use", () => {
    const good = [
      "el.dispatchEvent(new Ctor(type, { bubbles: bubbles, composed: true }));", "el.dispatchEvent(new win.Event(type, { bubbles: true }));", "zone.dispatchEvent(event);",
      "event = new win.DragEvent(type, { bubbles: true });", "fire(win, el, \"input\", true);", "fire(win, el, \"change\");", "function fire(win, el, type) {",
      "[\"dragenter\", \"dragover\", \"drop\"].forEach(function (type) {",
    ];
    for (const code of good) expect(FORBIDDEN.some(([, pattern]) => pattern.test(strip(code))), code).toBe(false);
  });
  it("the page scripts fire only the events a field needs", () => {
    const fired = new Set([...(strip(text("fill.js")) + strip(text("attach.js"))).matchAll(/fire\(\s*win\s*,\s*\w+\s*,\s*"(\w+)"/g)].map((m) => m[1]));
    expect([...fired].sort()).toEqual(["blur", "change", "focusout", "input"]);
  });
  it("the one array of event types in the page scripts is the drop sequence, and nothing else is dispatched in a loop", () => {
    const arrays = [...(strip(text("fill.js")) + strip(text("attach.js"))).matchAll(/\[\s*(?:"[a-z]+"\s*,\s*)+"[a-z]+"\s*\]\s*\.forEach/g)].map((m) => m[0].replace(/\s+/g, " "));
    expect(arrays).toEqual(['["dragenter", "dragover", "drop"].forEach']);
  });
});

describe("the submission watch reads, stores and offers; it asks for nothing and sends nothing", () => {
  const WATCH_FILES = ["watch.js", "watch-actions.js", "submission.js", "view-watch.js", "background.js"];
  const FORBIDDEN_WATCH = [
    ["a permission request", /permissions\s*\.\s*request\b/],
    ["the alarms API", /\balarms\b/],
    ["a timer in the worker or a module (the deadline is stored and checked on events)", /\bsetTimeout\s*\(|\bsetInterval\s*\(/],
    ["a network call from the watch itself", /\bfetch\s*\(|XMLHttpRequest|sendBeacon/],
    ["a page script file injected for the watch", /files\s*:/],
  ];
  it.each(FORBIDDEN_WATCH)("%s appears nowhere in the watch files", (_name, pattern) => {
    for (const file of WATCH_FILES) {
      const code = strip(text(file));
      // background.js has the Apply button's fetch (open-job.js is passed in); only the watch's own code is judged for fetch
      if (file === "background.js" && /fetch/.test(pattern.source)) continue;
      expect(code, file).not.toMatch(pattern);
    }
  });
  it("the guard fires: the table catches each deliberate violation", () => {
    for (const code of ["chrome.permissions.request({ origins })", "chrome.alarms.create('x', { delayInMinutes: 1 })", "setInterval(poll, 5000)", "await fetch(url)", "executeScript({ files: ['src/dom.js'] })"]) {
      expect(FORBIDDEN_WATCH.some(([, pattern]) => pattern.test(strip(code))), code).toBe(true);
    }
  });
  it("the page probe and the access check in page.js never request a permission and inject no file", () => {
    const code = strip(text("page.js"));
    for (const name of ["hasGrantedAccess", "probeText"]) {
      const body = code.slice(code.indexOf(`function ${name}`)).split(/\n}\n/)[0];
      expect(body, name).not.toMatch(/permissions\s*\.\s*request|files\s*:|activeTab/);
    }
    expect(code).toMatch(/permissions\s*\.\s*contains/);
  });
  it("the only record call in the watch files is the banner's own action", () => {
    expect(strip(text("watch-actions.js")).match(/client\s*\.\s*record\s*\(/g)).toHaveLength(1);
    for (const file of ["watch.js", "submission.js", "background.js"]) expect(strip(text(file)), file).not.toMatch(/\brecord\s*\(|apply-record|client\./);
  });
  // Detection never records: the one way to a record is the banner's own button. The static rule is judged on every source
  // file, so a new caller (a poll, a timer, a storage listener, the worker) has to be written into this test first.
  const recordCallers = (files) => {
    const callers = [];
    for (const [name, code] of Object.entries(files)) {
      if (/\brecordWatched\b/.test(code)) callers.push(`${name}: recordWatched`);
      if (/client\s*\.\s*record\s*\(/.test(code)) callers.push(`${name}: client.record`);
    }
    return callers;
  };
  const sourceCode = () => Object.fromEntries(sources.map((file) => [file, strip(text(file))]));
  it("recordWatched is named only where it is defined (watch-actions.js) and in the banner button's handler (view-watch.js)", () => {
    const code = sourceCode();
    expect(recordCallers(code).sort()).toEqual([
      "record-actions.js: client.record", "view-watch.js: recordWatched", "watch-actions.js: client.record", "watch-actions.js: recordWatched",
    ]);
    expect(code["view-watch.js"].match(/recordWatched/g)).toHaveLength(1);
    expect(code["view-watch.js"]).toMatch(/button\(\s*"Record as applied",\s*"record-watch",\s*\(\)\s*=>\s*app\.actions\.recordWatched\(tabId\)/);
    expect(code["watch-actions.js"].match(/recordWatched/g)).toHaveLength(1); // the export; nothing in this file calls it
    expect(code["watch-actions.js"]).toMatch(/recordWatched:\s*record\b/);
  });
  it("inside watch-actions.js the record function is declared once and called by nothing (not the poll, the sync, the dismiss or a timer)", () => {
    const code = strip(text("watch-actions.js"));
    expect(code.match(/(?<![.\w])record\s*\(/g)).toHaveLength(1); // the declaration: async function record(tabId)
    expect(code).toMatch(/async function record\(tabId\)/);
  });
  it("the guard fires: a caller outside the banner button is found", () => {
    const bad = { "watch-actions.js": "async function poll() { await app.actions.recordWatched(id); }", "panel-app.js": "setTimeout(() => app.actions.recordWatched(1), 100);", "background.js": "client.record(payload)" };
    expect(recordCallers(bad)).toEqual(["watch-actions.js: recordWatched", "panel-app.js: recordWatched", "background.js: client.record"]);
  });
  it("declares no alarms permission and no new host access", () => {
    const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    expect(manifest.permissions).not.toContain("alarms");
    expect(manifest.host_permissions).toBeUndefined();
  });
});

describe("panel.html", () => {
  const html = readFileSync(new URL("panel.html", SRC), "utf8");
  it("has no inline script, inline handler, remote resource or style attribute", () => {
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).toMatch(/<script[^>]*type="module"[^>]*src="panel\.js"/);
  });
});

describe("manifest", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  it("has the side panel, module worker, action and a strict extension-page CSP", () => {
    expect(manifest.side_panel).toEqual({ default_path: "src/panel.html" });
    expect(manifest.background).toEqual({ service_worker: "src/background.js", type: "module" });
    expect(manifest.action).toBeTruthy();
    // connect-src pins where the token can go even if the URL validation ever regressed (and it names 127.0.0.1 only)
    expect(manifest.content_security_policy).toEqual({ extension_pages: "script-src 'self'; object-src 'self'; connect-src http://127.0.0.1:*" });
  });
  it("lets only a page on 127.0.0.1 send it messages (the Apply button); the handler then checks the exact port", () => {
    expect(manifest.externally_connectable).toEqual({ matches: ["http://127.0.0.1/*"] });
  });
  it("exposes no files to web pages and holds no host access unless the applicant grants one", () => {
    expect(manifest.web_accessible_resources).toBeUndefined();
    // With a host permission Chrome sends no Origin header on GETs to that host, and the server's origin gate would
    // 403 the extension. Without one, fetches are ordinary CORS requests (Origin + preflight) that the server answers.
    expect(manifest.host_permissions).toBeUndefined();
    // Requested at runtime, for one origin at a time, only when injection is refused (never granted by default).
    expect(manifest.optional_host_permissions).toEqual(["https://*/*", "http://*/*"]);
    expect(JSON.stringify(manifest)).not.toContain("<all_urls>");
    expect(manifest.permissions.sort()).toEqual(["activeTab", "downloads", "scripting", "sidePanel", "storage", "tabs"]); // downloads: the Download button of a job's resume and cover letter (file-actions.js)
    expect(manifest.key).toBeTruthy();
  });
});

describe("enums mirror the server", () => {
  const root = new URL("../../", import.meta.url);
  const list = (source, name) => [...source.match(new RegExp(`${name}\\s*=\\s*[\\[(]([^\\])]*)[\\])]`))[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  it("ATS vendors and cover modes match local/lib/field-enums.ts", () => {
    const ts = readFileSync(new URL("local/lib/field-enums.ts", root), "utf8");
    expect([...ATS_VENDORS]).toEqual(list(ts, "ATS_VENDORS"));
    expect([...COVER_MODES]).toEqual(list(ts, "COVER_MODES"));
  });
  it("the source word the panel sends with a link save is the one the bind route accepts (PANEL_SOURCE in local/lib/ext.ts)", async () => {
    const { LINK_SOURCE } = await import("../src/attach-actions.js");
    const ts = readFileSync(new URL("local/lib/ext.ts", root), "utf8");
    expect(ts.match(/PANEL_SOURCE = "([^"]*)";/)[1]).toBe(LINK_SOURCE);
  });
  it("the job reference pattern matches JOB_REF in local/lib/actions.ts", () => {
    const ts = readFileSync(new URL("local/lib/actions.ts", root), "utf8");
    expect(ts.match(/export const JOB_REF = \/(.*)\/;/)[1]).toBe(JOB_REF.source);
  });
  it("the panel's upload name patterns match RESUME_SHAPE and COVER_SHAPE in local/lib/upload-gate.ts (the page script's are compared by behaviour in attach-hardening.test.js)", async () => {
    const { RESUME_NAME, COVER_NAME } = await import("../src/attach-slots.js");
    const ts = readFileSync(new URL("local/lib/upload-gate.ts", root), "utf8");
    expect(ts.match(/RESUME_SHAPE = \/(.*)\/;/)[1]).toBe(RESUME_NAME.source.replace(/\\\//g, "/"));
    expect(ts.match(/COVER_SHAPE = \/(.*)\/;/)[1]).toBe(COVER_NAME.source.replace(/\\\//g, "/"));
  });
  it("the [withheld] placeholder matches WITHHELD_PLACEHOLDER in local/lib/ext-input.ts (the record route's second guard)", async () => {
    const { WITHHELD } = await import("../src/record.js");
    const ts = readFileSync(new URL("local/lib/ext-input.ts", root), "utf8");
    expect(ts.match(/WITHHELD_PLACEHOLDER = "(.*)";/)[1]).toBe(WITHHELD);
  });
  it("the statuses at or after applied match the record route's (a one-tap record of such a job is refused)", async () => {
    const { RECORDED_STATUSES } = await import("../src/record-flow.js");
    const ts = readFileSync(new URL("local/lib/ext.ts", root), "utf8");
    const list = ts.match(/RECORDED_STATUSES: ReadonlySet<string> = new Set\(\[(.*)\]\)/)[1].match(/"([a-z]+)"/g).map((s) => s.replaceAll('"', ""));
    expect([...RECORDED_STATUSES].sort()).toEqual(list.sort());
  });
  it("the pre-submit basis matches RECORD_BASES in local/lib/ext-input.ts and PRE_SUBMIT_BASIS in jobfinder/apply_record.py", async () => {
    const { PRE_SUBMIT } = await import("../src/record-flow.js");
    const ts = readFileSync(new URL("local/lib/ext-input.ts", root), "utf8");
    const py = readFileSync(new URL("jobfinder/apply_record.py", root), "utf8");
    expect(ts.match(/RECORD_BASES = \["([^"]*)"\]/)[1]).toBe(PRE_SUBMIT);
    expect(py.match(/PRE_SUBMIT_BASIS = "([^"]*)"/)[1]).toBe(PRE_SUBMIT);
  });
  it("jf's own pay placeholder matches COMP_WITHHELD_PLACEHOLDER in local/lib/ext-input.ts (the route refuses it as a value)", () => {
    const ts = readFileSync(new URL("local/lib/ext-input.ts", root), "utf8");
    const py = readFileSync(new URL("jobfinder/apply_record.py", root), "utf8");
    expect(ts.match(/COMP_WITHHELD_PLACEHOLDER = "(.*)";/)[1]).toBe(py.match(/COMP_WITHHELD = "(.*)"/)[1]);
  });
  it("the saved copy's limits match the record route's (a value or a list the route would refuse is never saved whole)", async () => {
    const { MAX_LIST_ITEMS, MAX_VALUE_CHARS } = await import("../src/record.js");
    const { MAX_SNAPSHOT_ROWS } = await import("../src/bindings.js");
    const ts = readFileSync(new URL("local/lib/ext-input.ts", root), "utf8");
    const number = (name) => Number(ts.match(new RegExp(`${name} = ([0-9_]+);`))[1].replace(/_/g, ""));
    expect(MAX_VALUE_CHARS).toBe(number("MAX_VALUE_TEXT"));
    expect(MAX_LIST_ITEMS).toBe(number("MAX_LIST_VALUES"));
    expect(MAX_SNAPSHOT_ROWS).toBe(number("MAX_RECORD_ROWS"));
  });
  it("the embedded ATS host list matches EMBEDDED_ATS_HOSTS in jobfinder/platforms.py, in order", async () => {
    const { EMBEDDED_ATS_HOSTS } = await import("../src/ats-hosts.js");
    const py = readFileSync(new URL("jobfinder/platforms.py", root), "utf8");
    expect([...EMBEDDED_ATS_HOSTS]).toEqual(list(py, "EMBEDDED_ATS_HOSTS"));
  });
  it("apply methods match jobfinder/model.py", () => {
    const py = readFileSync(new URL("jobfinder/model.py", root), "utf8");
    expect([...APPLY_METHODS]).toEqual(list(py, "APPLY_METHODS"));
  });
});

/**
 * Ways a source file could reach the run, cancel, status or approve routes (or the confirm-gated docs functions) without the panel's
 * confirm buttons. Static text can never prove a program safe: this closes the spellings a careless edit would use (a name, a
 * destructured name, a built name or path, a variable holding the client, computed access, the client taken apart) and fails the
 * build for each. docs-actions.js and api.js define the routes and are exempt from the route rules.
 */
function routeBypasses(file, code) {
  const out = new Set();
  const routeOwner = file === "api.js" || file === "docs-actions.js";
  if (!routeOwner) {
    if (/\b(runStart|runCancel|runStatus)\b|\.approve\b|\{[^{}]*\bapprove\b[^{}]*\}\s*=(?!=)/.test(code)) out.add("a route function by name");
    if (/\/api\/ext|["'`]\/?api["'`]|["'`]\/?ext\/|\/ext\/(run|approve)/.test(code)) out.add("a route path");
    if (/\bclient\s*\[/.test(code)) out.add("computed access on the client");
    if (file !== "panel-app.js" && /(?:=|\(|,|:|return)\s*(?:app\.)?client\s*(?:[;,)}\]]|$)/m.test(code)) out.add("the client held in a variable");
    if (/\b(Reflect|Object)\s*\.\s*\w+\s*\(\s*(?:app\.)?client\b/.test(code)) out.add("the client taken apart");
  }
  // The Find jobs routes: api.js defines them, find-actions.js is the one caller (through startFind, decide and addPage).
  if (file !== "api.js" && file !== "find-actions.js" && /\b(findRun|findStatus|findCancel|candidateDecide|pageCandidate)\b|\bclient\s*\.\s*candidates\b/.test(code)) out.add("a Find jobs route function");
  if (file !== "find-actions.js" && file !== "page.js") {
    const rest = code.replace(/button\("[^"]*", "confirm-(?:find|add-page)", \(\) => app\.actions\.(?:startFind|addPage)\(\)/g, ""); // the two second-click buttons of the views
    if (/\b(startFind|addPage|readText)\b/.test(rest)) out.add("a Find jobs function outside its confirm button");
  }
  if (file !== "docs-actions.js") {
    if (/\bactions\s*\[/.test(code)) out.add("computed access on the actions");
    const rest = file === "view-docs.js" ? code.replace(/\(\) => app\.actions\.(generateDocs|approveDocs|askGenerate|askApprove)\(\)/g, "") : code;
    if (/\b(generateDocs|approveDocs|askGenerate|askApprove)\b/.test(rest)) out.add("a docs function outside its confirm button");
  }
  // Draft answer: api.js defines the three routes, answer-actions.js is the one caller, and the start sits behind the confirmation's own button.
  if (file !== "api.js" && file !== "answer-actions.js" && /\b(answerStart|answerStatus|answerCheck)\b/.test(code)) out.add("an answer route function");
  if (file !== "answer-actions.js") {
    const rest = file === "view-answer.js" ? code.replace(/button\("Yes, draft it", "confirm-draft", \(\) => app\.actions\.draftAnswer\(key\)/g, "") : code;
    if (/\bdraftAnswer\b/.test(rest)) out.add("a draft function outside its confirm button");
  }
  // Plan with Claude: api.js defines the five routes, form-plan-actions.js is the one caller, and the start sits behind the confirmation's own button.
  if (file !== "api.js" && file !== "form-plan-actions.js" && !(file === "form-plan-fill.js" && !/\bformPlan(?:Status|Edit|Cancel)\b|\.\s*formPlan\s*\(/.test(code)) && /\bformPlan(?:Status|Edit|Values|Cancel)\b|\.\s*formPlan\s*\(/.test(code)) out.add("a form plan route function");
  if (file !== "form-plan-actions.js") {
    const rest = file === "view-form-plan.js" ? code.replace(/button\("Yes, plan it", "confirm-plan", \(\) => app\.actions\.startPlan\(\)/g, "") : code;
    if (/\bstartPlan\b/.test(rest)) out.add("a plan function outside its confirm button");
  }
  return [...out];
}

describe("the Documents step mirrors the manager and can start a run only from its confirmation", () => {
  const root = new URL("../../", import.meta.url);
  const ts = () => readFileSync(new URL("local/lib/documents-copy.ts", root), "utf8");

  it("the draft files, their labels and the How to approve steps match local/lib/documents-copy.ts", async () => {
    const { DRAFT_FILES, HOW_TO_APPROVE } = await import("../src/docs-copy.js");
    const labels = [...ts().match(/DRAFT_FILE_LABELS[^=]*=\s*\[([\s\S]*?)\n\];/)[1].matchAll(/\["([^"]+)", "([^"]+)"\]/g)].map((m) => [m[1], m[2]]);
    expect(DRAFT_FILES).toEqual(labels);
    const steps = [...ts().match(/HOW_TO_APPROVE[^=]*=\s*\[([\s\S]*?)\n\];/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(HOW_TO_APPROVE).toEqual(steps);
  });

  it("the six draft names are the server's DRAFT_COMPLETE (the rule Approve documents uses) and the runner's draft list", async () => {
    const { DRAFT_NAMES } = await import("../src/docs-copy.js");
    const complete = [...ts().match(/DRAFT_COMPLETE = \[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect([...DRAFT_NAMES].sort()).toEqual([...complete].sort());
    const py = readFileSync(new URL("jobfinder/tailor_guard.py", root), "utf8");
    const required = [...py.match(/REQUIRED_FILES = \(([^)]*)\)/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const optional = [...py.match(/OPTIONAL_FILES = \(([^)]*)\)/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect([...DRAFT_NAMES].sort()).toEqual([...required, ...optional].sort());
  });

  it("the two Generate confirmations are pinned as they are: the panel keeps its own wording (a follow-up bullet records the difference)", async () => {
    const { GENERATE_CONFIRM } = await import("../src/docs-copy.js");
    expect(GENERATE_CONFIRM).toBe("Runs /jf-tailor with Claude on your account. Uses your Claude usage. Takes a few minutes.");
    expect(ts().match(/GENERATE_CONFIRM = "([^"]*)"/)[1]).toBe("Runs Claude on this job to draft the resume and cover letter. Uses your Claude usage. Takes a few minutes. Nothing is sent or published.");
  });

  it("the Approve confirmation matches approveConfirm in local/lib/documents-copy.ts", async () => {
    const { approveConfirm } = await import("../src/docs-copy.js");
    const template = ts().match(/approveConfirm = \(company: string\): string =>\s*`([^`]*)`/)[1];
    expect(approveConfirm("Acme")).toBe(template.replace("${company}", "Acme"));
  });

  it("the site-off steps, confirmation, notice and the two site-only drafts match local/lib/documents-copy.ts", async () => {
    const { HOW_TO_APPROVE_SITE_OFF, SITE_ONLY_DRAFTS, approveConfirmSiteOff, draftNamesFor } = await import("../src/docs-copy.js");
    const steps = [...ts().match(/HOW_TO_APPROVE_SITE_OFF[^=]*=\s*\[([\s\S]*?)\n\];/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(HOW_TO_APPROVE_SITE_OFF).toEqual(steps);
    const template = ts().match(/approveConfirmSiteOff = \(company: string\): string =>\s*`([^`]*)`/)[1];
    expect(approveConfirmSiteOff("Acme")).toBe(template.replace("${company}", "Acme"));
    const siteOnly = [...ts().match(/SITE_ONLY_DRAFTS[^=]*=\s*new Set\(\[([^\]]*)\]\)/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect([...SITE_ONLY_DRAFTS].sort()).toEqual([...siteOnly].sort());
    const complete = [...ts().match(/DRAFT_COMPLETE = \[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(draftNamesFor(false).sort()).toEqual(complete.filter((name) => !siteOnly.includes(name)).sort());
    expect(HOW_TO_APPROVE_SITE_OFF[2]).toBe("Press Approve documents. It checks the drafts and renders the resume and cover letter PDFs.");
  });

  it("only docs-actions.js calls the run and approve routes, and only through generateDocs and approveDocs", () => {
    const actions = strip(text("docs-actions.js"));
    expect(actions.match(/client\.runStart\(/g)).toHaveLength(1);
    expect(actions.match(/client\.approve\(/g)).toHaveLength(1);
    expect(actions).toMatch(/confirmed\("generate", async \(job\) => \{\s*const answer = await app\.client\.runStart/);
    expect(actions).toMatch(/confirmed\("approve", async \(job\) => \{[\s\S]*?answer = await app\.client\.approve\(job\.id\)/);
  });

  it("no other module reaches the run, cancel, status or approve routes, by name, by a built name or path, or through the client object", () => {
    const found = {};
    for (const file of sources) {
      const problems = routeBypasses(file, strip(text(file)));
      if (problems.length > 0) found[file] = problems;
    }
    expect(found).toEqual({});
  });

  it("the guard fires: each way around the confirm buttons is found", () => {
    const bad = {
      "client[\"run\"+\"Start\"](id)": ["computed access on the client"],
      "const { runStart } = app.client; runStart(id);": ["a route function by name"],
      "const { approve } = client;": ["a route function by name"],
      "app.client.approve(job.id)": ["a route function by name"],
      "const p = '/api/ext/' + 'run'; fetch(p)": ["a route path"],
      "fetch(`/api/ext/${name}`)": ["a route path"],
      "const base = '/api'; fetch(base + '/ext/approve')": ["a route path"],
      "const c = app.client; c.runCancel(id);": ["a route function by name", "the client held in a variable"],
      "const c = app.client; c[name](id);": ["the client held in a variable"],
      "Object.entries(app.client).forEach(([k, f]) => f(id))": ["the client taken apart"],
      "Reflect.get(app.client, 'run' + 'Start')(id)": ["the client taken apart"],
      "app.actions.askGenerate(); app.actions.generateDocs();": ["a docs function outside its confirm button"],
      "const { generateDocs } = app.actions; generateDocs();": ["a docs function outside its confirm button"],
      "app.actions[\"generate\" + \"Docs\"]()": ["computed access on the actions"],
      "setTimeout(() => app.actions.approveDocs(), 10)": ["a docs function outside its confirm button"],
      "const go = () => app.actions.askApprove();": ["a docs function outside its confirm button"],
    };
    for (const [code, kinds] of Object.entries(bad)) {
      const found = routeBypasses("evil.js", strip(code));
      for (const kind of kinds) expect(found, code).toContain(kind);
    }
  });

  it("the guard reads past a URL in a string: a bypass hidden behind it on the same line is found", () => {
    expect(routeBypasses("evil.js", strip('const u = "http://127.0.0.1"; client.runStart(id); // ok'))).toContain("a route function by name");
  });

  it("the guard stays quiet for the shapes the panel really uses", () => {
    const good = [
      "const plan = await app.client.fillPlan(job.id, ats, fields);", "await app.client.record(payload);", "await app.client.linkCheck(job.id);",
      "const url = await app.client.fileBlobUrl(job.id, name);", "app.actions.openMaterial(job, name)", "app.actions.cancelRunDocs()", "app.actions.refresh()",
      "button(\"Approve documents\", \"approve-docs\", () => app.actions.askApprove(), { class: \"primary\" })".replace("askApprove", "cancelConfirm"),
    ];
    for (const code of good) expect(routeBypasses("view-fill.js", strip(code)), code).toEqual([]);
  });

  it("generateDocs, approveDocs, askGenerate and askApprove are named only in docs-actions.js and in the buttons of view-docs.js", () => {
    const outside = sources.filter((f) => !["docs-actions.js", "view-docs.js"].includes(f) && /\b(generateDocs|approveDocs|askGenerate|askApprove)\b/.test(strip(text(f))));
    expect(outside).toEqual([]);
    const view = strip(text("view-docs.js"));
    expect(view.match(/\b(generateDocs|approveDocs|askGenerate|askApprove)\b/g)).toHaveLength(4);
    expect(view).toMatch(/button\("Yes, generate", "confirm-generate", \(\) => app\.actions\.generateDocs\(\)/);
    expect(view).toMatch(/button\("Yes, approve", "confirm-approve", \(\) => app\.actions\.approveDocs\(\)/);
    expect(view).toMatch(/button\(label, "generate-docs", \(\) => app\.actions\.askGenerate\(\)/);
    expect(view).toMatch(/button\("Approve documents", "approve-docs", \(\) => app\.actions\.askApprove\(\)/);
  });

  it("the Approve wait is longer than the server's own worst case: the render, validate, index and a little for the queue", () => {
    const actions = readFileSync(new URL("local/lib/actions.ts", root), "utf8");
    const jf = readFileSync(new URL("local/lib/jf.ts", root), "utf8");
    const num = (source, name) => Number(source.match(new RegExp(`${name} = ([0-9_]+);`))[1].replace(/_/g, ""));
    const worst = num(actions, "FINALIZE_TIMEOUT_MS") + 2 * num(jf, "TIMEOUT_MS");
    return import("../src/api.js").then(({ APPROVE_TIMEOUT_MS }) => {
      expect(APPROVE_TIMEOUT_MS).toBeGreaterThanOrEqual(worst + 30_000);
    });
  });

  it("the Generate wait covers the server's slow steps at their limit: the posting and the move, each a write, validate and index", () => {
    const jf = readFileSync(new URL("local/lib/jf.ts", root), "utf8");
    const step = Number(jf.match(/TIMEOUT_MS = ([0-9_]+);/)[1].replace(/_/g, ""));
    return import("../src/api.js").then(({ GENERATE_TIMEOUT_MS }) => {
      expect(GENERATE_TIMEOUT_MS).toBeGreaterThanOrEqual(6 * step + 30_000);
    });
  });

  it("a click that only asks (askGenerate, askApprove) sends no request", () => {
    const actions = strip(text("docs-actions.js"));
    const ask = actions.match(/function ask\(kind\) \{[\s\S]*?\n  \}/)[0];
    expect(ask).not.toMatch(/client\./);
  });
});

describe("Find jobs and Add this page as a job: confirmed, never on LinkedIn, read only on the click", () => {
  const root = new URL("../../", import.meta.url);
  const read = (path) => readFileSync(new URL(path, root), "utf8");
  const find = () => strip(text("find-actions.js"));
  const body = (code, name) => code.slice(code.indexOf(name)).split(/\n  }\n/)[0];

  it("the confirmation texts, the three starts and the run labels match the manager's copy", async () => {
    const copy = await import("../src/find-copy.js");
    const docs = read("local/lib/documents-copy.ts");
    expect(copy.FIND_RUN_CONFIRM).toBe(docs.match(/FIND_CONFIRM = "([^"]*)"/)[1]);
    expect(copy.FIND_WEB_WARNING).toBe(docs.match(/FIND_WEB_WARNING = "([^"]*)"/)[1]);
    expect(copy.FIND_ALERTS_LOOKUP).toBe(docs.match(/FIND_ALERTS_LOOKUP = "([^"]*)"/)[1]);
    const client = read("local/lib/find-client.ts");
    const labels = [...client.match(/SEARCH_LABELS[^=]*=\s*\{([\s\S]*?)\n\};/)[1].matchAll(/(\w+): "([^"]*)"/g)].map((m) => [m[1], m[2]]);
    expect(copy.FIND_STARTS).toEqual(labels);
    const runLabels = Object.fromEntries([...client.match(/RUN_MODE_LABELS[^=]*=\s*\{([\s\S]*?)\n\};/)[1].matchAll(/(\w+): "([^"]*)"/g)].map((m) => [m[1], m[2]]));
    expect(copy.RUN_MODE_LABELS).toEqual(runLabels);
    expect(copy.MAX_SEARCH_TEXT).toBe(Number(client.match(/MAX_SEARCH_TEXT = (\d+)/)[1]));
    expect(copy.MAX_IGNORE_REASON).toBe(Number(client.match(/MAX_IGNORE_REASON = (\d+)/)[1]));
  });

  it("the panel's starts, text and page caps are the ones the routes enforce", async () => {
    const copy = await import("../src/find-copy.js");
    const server = read("local/lib/ext-find.ts");
    expect(copy.FIND_STARTS.map(([mode]) => mode)).toEqual([...server.match(/PANEL_FIND_MODES = \[([^\]]*)\]/)[1].matchAll(/"(\w+)"/g)].map((m) => m[1]));
    expect(copy.MAX_PAGE_TEXT).toBe(Number(server.match(/PAGE_TEXT_CAP = ([0-9_]+)/)[1].replace(/_/g, "")));
    expect(copy.MAX_PAGE_TITLE).toBe(Number(server.match(/MAX_TITLE = (\d+)/)[1]));
    expect(copy.MAX_PAGE_COMPANY).toBe(Number(server.match(/MAX_COMPANY = (\d+)/)[1]));
    expect(Number(strip(text("page.js")).match(/PROBE_MAX_CHARS = ([0-9_]+)/)[1].replace(/_/g, ""))).toBe(copy.MAX_PAGE_TEXT); // the page read stops where the route cuts
  });

  it("only find-actions.js calls the Find jobs routes, each once, and the sends sit in startFind, decide and addPage", () => {
    const code = find();
    expect(code.match(/client\.findRun\(/g)).toHaveLength(1);
    expect(code.match(/client\.pageCandidate\(/g)).toHaveLength(1);
    expect(code.match(/client\.candidateDecide\(/g)).toHaveLength(1);
    expect(code).toMatch(/async function startFind\(\) \{[\s\S]*?await app\.client\.findRun\(/);
    expect(code).toMatch(/async function decide\([^)]*\) \{[\s\S]*?await app\.client\.candidateDecide\(/);
    expect(code).toMatch(/async function addPage\(\) \{[\s\S]*?await app\.client\.pageCandidate\(/);
    const found = {};
    for (const file of sources) {
      const problems = routeBypasses(file, strip(text(file)));
      if (problems.length > 0) found[file] = problems;
    }
    expect(found).toEqual({});
  });

  it("the guard fires: each way around the Find jobs confirmations is found", () => {
    const bad = {
      "await app.client.findRun('boards')": ["a Find jobs route function"],
      "const { pageCandidate } = app.client;": ["a Find jobs route function"],
      "app.client.candidateDecide(run, id, 'accept')": ["a Find jobs route function"],
      "const list = await client.candidates();": ["a Find jobs route function"],
      "app.actions.startFind();": ["a Find jobs function outside its confirm button"],
      "setTimeout(() => app.actions.addPage(), 5)": ["a Find jobs function outside its confirm button"],
      "const text = await createPage(chrome, tab).readText();": ["a Find jobs function outside its confirm button"],
    };
    for (const [code, kinds] of Object.entries(bad)) {
      const found = routeBypasses("evil.js", strip(code));
      for (const kind of kinds) expect(found, code).toContain(kind);
    }
    expect(routeBypasses("view-find.js", strip('button("Yes, run it", "confirm-find", () => app.actions.startFind(), {})'))).toEqual([]);
  });

  it("startFind and addPage are named only in find-actions.js and in the two buttons of the views", () => {
    const outside = sources.filter((f) => !["find-actions.js", "view-find.js", "view-job.js"].includes(f) && /\b(startFind|addPage|askFind|askAddPage)\b/.test(strip(text(f))));
    expect(outside).toEqual([]);
    expect(strip(text("view-find.js")).match(/\bstartFind\b/g)).toHaveLength(1);
    expect(strip(text("view-job.js")).match(/\baddPage\b/g)).toHaveLength(1); // the second click
    expect(strip(text("view-job.js"))).toMatch(/button\("Yes, add it", "confirm-add-page", \(\) => app\.actions\.addPage\(\)/);
    expect(strip(text("view-find.js"))).toMatch(/button\("Yes, run it", "confirm-find", \(\) => app\.actions\.startFind\(\)/);
  });

  it("a click that only asks (askFind, askAddPage) sends no request and reads no page", () => {
    const code = find();
    for (const name of ["function askFind(", "function askAddPage("]) {
      const ask = body(code, name);
      expect(ask, name).not.toMatch(/client\.|readText|createPage|executeScript/);
    }
  });

  it("addPage refuses a LinkedIn address before it reads the page or sends anything, and reads only through readText", () => {
    const code = find();
    const add = body(code, "async function addPage(");
    expect(add.indexOf("isLinkedInUrl(")).toBeGreaterThan(-1);
    expect(add.indexOf("isLinkedInUrl(")).toBeLessThan(add.indexOf("readText()"));
    expect(add.indexOf("readText()")).toBeLessThan(add.indexOf("client.pageCandidate("));
    expect(code).not.toMatch(/executeScript|chrome\.scripting|innerText|textContent/); // the page is read in page.js, by one function
    expect(strip(text("view-job.js"))).toMatch(/pageOffer\(state\)/);
    expect(strip(text("find-actions.js"))).toMatch(/isLinkedInUrl\(url\)/); // pageOffer: the button is not rendered there
  });

  it("the page address comes from the tab Chrome reports, read fresh before and after the page is read, never from the page", () => {
    const add = body(find(), "async function addPage(");
    expect(add).toMatch(/pageAddress\(after\.url\)/);
    expect(add.match(/freshTab\(tab\.id\)/g)).toHaveLength(2);
    expect(add.indexOf("requireSamePage(before")).toBeLessThan(add.indexOf("readText()"));
    expect(add.indexOf("readText()")).toBeLessThan(add.indexOf("requireSamePage(after"));
    expect(add.indexOf("requireSamePage(after")).toBeLessThan(add.indexOf("client.pageCandidate("));
    expect(add).not.toMatch(/document|location\.href|window\./);
    expect(find()).toMatch(/chrome\.tabs\.get\(id\)/);
  });

  it("page.js readText injects no file, and the function it injects answers null on a LinkedIn host before it reads anything", () => {
    const code = strip(text("page.js"));
    const read = body(code, "async function readText(");
    expect(read).not.toMatch(/files\s*:|\.click\b/);
    expect(read).toMatch(/readPageText\(api, tab\.id\)/);
    const inject = code.slice(code.indexOf("async function readPageText(")).split(/\n}\n/)[0];
    expect(inject).not.toMatch(/files\s*:|permissions\s*\.\s*request/);
    expect(inject.indexOf("linkedin")).toBeGreaterThan(-1);
    expect(inject.indexOf("return null")).toBeLessThan(inject.indexOf("innerText"));
    expect(inject).toContain(`/^${LINKEDIN_PATTERN}$/i`); // the same test as isLinkedInHost in dom.js
  });

  it("the panel's token-stripping repeats the server's on one table of addresses", async () => {
    const { withoutTokenParams } = await import("../src/page-url.js");
    const server = await import("../../local/lib/link-tokens.ts");
    const table = [
      "https://careers.example.com/jobs/1?gh_jid=4411&session=AAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "https://careers.example.com/apply?token=abcdefghijklmnopqrstuvwxyz0123&jid=12345678901234567890",
      "https://jobs.example.com/#/jobs/5?sig=ABCDEFGHIJKLMNOPQRSTUVWXYZ&ref=home",
      "https://jobs.example.com/p?reqid=ABCDEFGHIJKLMNOPQRSTUVWXYZ&x=1",
      "https://jobs.example.com/p?ABCDEFGHIJKLMNOPQRSTUVWXYZ0&y=2",
      "https://jobs.example.com/p?id=3f2b8c1e-9d4a-4c6b-8a7e-1f2d3c4b5a69&q=%E2%9C%93",
      "https://jobs.example.com/p",
    ];
    for (const url of table) expect(withoutTokenParams(url), url).toBe(server.withoutTokenParams(url));
  });
});

describe("Draft answer: asked first, started only from its confirmation, and written to a page only by Put in field", () => {
  const actions = () => strip(text("answer-actions.js"));
  const body = (code, name) => code.slice(code.indexOf(name)).split(/\n  }\n/)[0];

  it("only answer-actions.js calls the three answer routes, the start once and inside draftAnswer", () => {
    const code = actions();
    expect(code.match(/client\.answerStart\(/g)).toHaveLength(1);
    expect(code.match(/client\.answerStatus\(/g)).toHaveLength(1);
    expect(code.match(/client\.answerCheck\(/g)).toHaveLength(1);
    expect(code).toMatch(/async function draftAnswer\(key\) \{[\s\S]*?await app\.client\.answerStart\(/);
    const found = {};
    for (const file of sources) {
      const problems = routeBypasses(file, strip(text(file)));
      if (problems.length > 0) found[file] = problems;
    }
    expect(found).toEqual({});
  });

  it("the guard fires: each way around the confirmation is found", () => {
    const bad = {
      "await app.client.answerStart(job, q, 600)": ["an answer route function"],
      "const { answerStatus } = app.client;": ["an answer route function"],
      "app.actions.draftAnswer(key);": ["a draft function outside its confirm button"],
      "setTimeout(() => app.actions.draftAnswer(key), 5)": ["a draft function outside its confirm button"],
    };
    for (const [code, kinds] of Object.entries(bad)) {
      const found = routeBypasses("evil.js", strip(code));
      for (const kind of kinds) expect(found, code).toContain(kind);
    }
    expect(routeBypasses("view-answer.js", strip('button("Yes, draft it", "confirm-draft", () => app.actions.draftAnswer(key), {})'))).toEqual([]);
  });

  it("draftAnswer is named only in answer-actions.js and in the confirmation's button of view-answer.js", () => {
    const outside = sources.filter((f) => !["answer-actions.js", "view-answer.js"].includes(f) && /\bdraftAnswer\b/.test(strip(text(f))));
    expect(outside).toEqual([]);
    expect(strip(text("view-answer.js")).match(/\bdraftAnswer\b/g)).toHaveLength(1);
    expect(strip(text("view-answer.js"))).toMatch(/button\("Yes, draft it", "confirm-draft", \(\) => app\.actions\.draftAnswer\(key\)/);
  });

  it("a click that only asks (askDraft, cancelDraft, editAnswer) sends nothing and touches no page", () => {
    const code = actions();
    for (const name of ["function askDraft(", "function cancelDraft(", "function editAnswer("]) expect(body(code, name), name).not.toMatch(/client\.|pageFor|executeScript|createPage/);
  });

  it("putAnswer refuses LinkedIn before it asks the page for anything, fills one field with action fill, and only text boxes and text areas", () => {
    const put = body(actions(), "async function putAnswer(");
    expect(put.indexOf("isLinkedInUrl(")).toBeGreaterThan(-1);
    expect(put.indexOf("isLinkedInUrl(")).toBeLessThan(put.indexOf("pageFor("));
    expect(put.indexOf("assertCurrent(")).toBeLessThan(put.indexOf("page.apply("));
    expect(put.match(/page\.apply\(/g)).toHaveLength(1);
    expect(put).toMatch(/page\.apply\(\[\{ \.\.\.hit\.item, action: "fill", value: text \}\], true\)/);
    expect(actions()).toMatch(/WRITABLE = new Set\(\["text", "textarea"\]\)/);
    expect(put).toMatch(/WRITABLE\.has\(hit\.item\.widget\)/);
  });

  it("answer-actions.js and form-plan-fill.js are the only modules besides fill and attach that write to a page, and only through the page object", () => {
    const writers = sources.filter((f) => /\bpage\.(apply|attachFile)\(/.test(strip(text(f)))).sort();
    expect(writers).toEqual(["answer-actions.js", "attach-actions.js", "fill-actions.js", "form-plan-fill.js"]);
  });
});

describe("Plan with Claude: asked first, started only from its confirmation, written to a page only by Fill with plan", () => {
  const actions = () => strip(text("form-plan-actions.js"));
  const filling = () => strip(text("form-plan-fill.js"));
  const view = () => strip(text("view-form-plan.js"));
  const body = (code, name) => code.slice(code.indexOf(name)).split(/\n  }\n/)[0];

  it("only form-plan-actions.js and form-plan-fill.js (the values) call the five form plan routes, the start once and inside startPlan", () => {
    const code = actions();
    expect(code.match(/client\.formPlan\(/g)).toHaveLength(1);
    expect(code.match(/client\.formPlanStatus\(/g)).toHaveLength(1);
    expect(code.match(/client\.formPlanEdit\(/g)).toHaveLength(1);
    expect(code).not.toMatch(/client\.formPlanValues\(/);
    expect(filling().match(/client\.formPlanValues\(/g)).toHaveLength(1);
    expect(code.match(/client\.formPlanCancel\(/g)).toHaveLength(1);
    expect(code).toMatch(/async function startPlan\(\) \{[\s\S]*?await app\.client\.formPlan\(/);
    const found = {};
    for (const file of sources) {
      const problems = routeBypasses(file, strip(text(file)));
      if (problems.length > 0) found[file] = problems;
    }
    expect(found).toEqual({});
  });

  it("the guard fires: each way around the confirmation is found", () => {
    const bad = {
      "await app.client.formPlan(job.id, body)": ["a form plan route function"],
      "app.client.formPlanValues(job, n)": ["a form plan route function"],
      "const { formPlanStatus } = app.client;": ["a form plan route function"],
      "app.actions.startPlan();": ["a plan function outside its confirm button"],
      "setTimeout(() => app.actions.startPlan(), 5)": ["a plan function outside its confirm button"],
    };
    for (const [code, kinds] of Object.entries(bad)) {
      const found = routeBypasses("evil.js", strip(code));
      for (const kind of kinds) expect(found, code).toContain(kind);
    }
    expect(routeBypasses("view-form-plan.js", strip('button("Yes, plan it", "confirm-plan", () => app.actions.startPlan(), {})'))).toEqual([]);
  });

  it("startPlan is named only in form-plan-actions.js and in the confirmation's button of view-form-plan.js", () => {
    const outside = sources.filter((f) => !["form-plan-actions.js", "view-form-plan.js"].includes(f) && /\bstartPlan\b/.test(strip(text(f))));
    expect(outside).toEqual([]);
    expect(view().match(/\bstartPlan\b/g)).toHaveLength(1);
    expect(view()).toMatch(/button\("Yes, plan it", "confirm-plan", \(\) => app\.actions\.startPlan\(\)/);
  });

  it("the question and the cancel of a question send nothing and write nothing", () => {
    const code = actions();
    expect(body(code, "function cancelAsk(")).not.toMatch(/client\.|pageFor|executeScript|createPage/);
    expect(body(code, "function setTyped(")).not.toMatch(/client\.|pageFor|executeScript|createPage/);
  });

  it("neither new file clicks, submits or dispatches a mouse event", () => {
    for (const code of [actions(), filling(), view()]) {
      expect(code).not.toMatch(/\bclick\s*\(/);
      expect(code).not.toMatch(/dispatchEvent\s*\(\s*new\s+MouseEvent/);
      expect(code).not.toMatch(/\bsubmit\s*\(/);
    }
  });

  it("fillWithPlan refuses LinkedIn before it asks the manager or the page for anything, and writes through one apply and the attach path only", () => {
    const fill = body(filling(), "async function fillWithPlan(");
    const put = body(filling(), "async function put(");
    expect(fill.indexOf("isLinkedInUrl(")).toBeGreaterThan(-1);
    expect(fill.indexOf("isLinkedInUrl(")).toBeLessThan(fill.indexOf("openForm("));
    expect(fill.indexOf("openForm(")).toBeLessThan(fill.indexOf("client.formPlanValues("));
    expect(filling().match(/page\.apply\(/g)).toHaveLength(1);
    expect(put).toMatch(/page\.apply\(items, false\)/);
    expect(put.indexOf("assertCurrent(")).toBeLessThan(put.indexOf("page.apply("));
    expect(filling().match(/(?<!function )\bput\(/g)).toHaveLength(2); // the fill, and its one retry
    expect(filling().match(/(?<!function )\bretry\(/g)).toHaveLength(1);
    expect(filling().match(/attachPlanned\(/g)).toHaveLength(1);
    expect(actions() + filling()).not.toMatch(/page\.attachFile\(/);
  });

  it("a plan is never asked for or started by the code itself: askPlan is named only by its two buttons", () => {
    for (const file of sources.filter((f) => !["form-plan-actions.js", "view-form-plan.js"].includes(f))) expect(strip(text(file)), file).not.toMatch(/\baskPlan\b/);
    expect(actions().match(/\baskPlan\b/g)).toHaveLength(2); // its declaration and the export
    expect(view().match(/\(\) => app\.actions\.askPlan\(/g)).toHaveLength(2);
    expect(view().match(/\baskPlan\b/g)).toHaveLength(2);
  });

  it("the executable plan's values are never put in storage: bindings.js keeps the inventory (id, label, widget) and the report only", () => {
    const code = strip(text("bindings.js"));
    expect(code).toMatch(/export (?:async )?function saveFormPlan|export const saveFormPlan/);
    expect(code).not.toMatch(/formPlanValues|execRows/);
  });
});
