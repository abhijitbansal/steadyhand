import { describe, expect, it } from "vitest";
import { fixture, golden, loadPage } from "./helpers.js";

const scan = (html) => {
  const page = loadPage(`<!doctype html><body>${html}</body>`);
  return { ...page, fields: page.jf.scanForm(page.doc) };
};
const byLabel = (fields, label) => fields.find((f) => f.label === label);

// Labels Python's jobfinder/forms.py lists that scanForm deliberately does not return. Each is justified; the test
// fails if one of them shows up in scanForm (so the tolerance cannot hide a behaviour change) or if the golden gains
// a label that is neither returned nor listed here.
const PYTHON_ONLY = {
  // Submit buttons are controls the extension never touches; they are not form fields. Hidden file inputs ARE
  // returned (like forms.py): the upload is never filled, but its file name is the record's evidence of what was sent.
  ashby_like: ["Submit Application"],
  greenhouse_like: ["Submit application"],
  workday_like_step: ["Save and Continue"],
  // The new Greenhouse job board: the visible "Attach" button is not a field; both uploads are named by their group's heading.
  greenhouse_board_upload: ["Submit application"],
  ashby_entry: ["Submit Application"],
  lever_cards: ["Submit application"],
  question_traps: [],
};

describe("scanForm against the Python label extraction (golden files)", () => {
  for (const name of Object.keys(PYTHON_ONLY)) {
    it(`${name}: label set equals the golden except for the justified differences`, () => {
      const { jf, doc } = loadPage(fixture(name));
      const labels = [...new Set(jf.scanForm(doc).map((f) => f.label))].sort();
      const want = golden(name).filter((l) => !PYTHON_ONLY[name].includes(l)).sort();
      expect(labels).toEqual(want);
      for (const skipped of PYTHON_ONLY[name]) {
        expect(golden(name)).toContain(skipped); // the tolerance list only names labels the golden really has
        expect(labels).not.toContain(skipped);
      }
    });
  }

  it("greenhouse_like: widgets, options and required flags", () => {
    const { jf, doc } = loadPage(fixture("greenhouse_like"));
    const fields = jf.scanForm(doc);
    const widgets = Object.fromEntries(fields.map((f) => [f.label, f.widget]));
    expect(widgets).toMatchObject({
      "First Name": "text", Email: "text", Phone: "text", "Phone country flyout": "react-select",
      Country: "react-select", "Are you legally authorized to work in this country?": "typeahead",
      "How did you hear about this role?": "select", "Resume/CV": "file", "Cover letter": "textarea",
      "Will you now or in the future require sponsorship?": "radio",
      "Send me text updates about this application": "checkbox", "I acknowledge the Privacy Notice": "react-select",
    });
    expect(byLabel(fields, "Will you now or in the future require sponsorship?").options).toEqual(["Yes", "No"]);
    expect(byLabel(fields, "How did you hear about this role?").options).toEqual(["Job board"]);
    expect(byLabel(fields, "First Name").required).toBe(true);
    expect(byLabel(fields, "Resume/CV").required).toBe(true);
    expect(byLabel(fields, "Phone").required).toBe(false);
    expect(byLabel(fields, "Country").required).toBe(true);
  });

  it("workday_like_step: date groups are one field, custom checkbox is a checkbox, a button that opens a list is a dropdown", () => {
    const { jf, doc } = loadPage(fixture("workday_like_step"));
    const fields = jf.scanForm(doc);
    expect(byLabel(fields, "From").widget).toBe("date");
    expect(byLabel(fields, "From").required).toBe(true);
    expect(byLabel(fields, "To").required).toBe(false);
    expect(byLabel(fields, "I currently work here").widget).toBe("checkbox");
    expect(byLabel(fields, "Country").widget).toBe("react-select");
    expect(byLabel(fields, "Job Title").required).toBe(true);
    expect(fields.filter((f) => f.label === "Month" || f.label === "Year")).toEqual([]);
  });

  it("ashby_like: placeholder labels, preceding question text and button groups", () => {
    const { jf, doc } = loadPage(fixture("ashby_like"));
    const fields = jf.scanForm(doc);
    expect(byLabel(fields, "Full name").widget).toBe("text");
    expect(byLabel(fields, "Why this role?").widget).toBe("textarea");
    expect(byLabel(fields, "Location").widget).toBe("typeahead");
    const group = byLabel(fields, "Are you legally authorized to work in the United States?");
    expect(group).toMatchObject({ widget: "radio", required: true, options: ["Yes", "No"] });
    expect(doc.querySelectorAll("button[data-jf-id]").length).toBe(0); // buttons are never tagged: nothing to click
  });
});

describe("the question in a field's own block (Ashby and Lever markup)", () => {
  const ask = (name, text) => `<div class="application-label">${text}</div><div><textarea name="${name}"></textarea></div>`;

  it("names the fields, and a Yes / No group is one radio field with its state checkbox inside", () => {
    const { jf, doc } = loadPage(fixture("ashby_entry"));
    const fields = jf.scanForm(doc);
    expect(byLabel(fields, "Are you authorized to work lawfully in the United States?")).toMatchObject({ widget: "radio", required: true, options: ["Yes", "No"] });
    expect(byLabel(fields, "May we share your information with other organizations?")).toMatchObject({ widget: "radio", required: false });
    expect(byLabel(fields, "Gender").options).toEqual(["Male", "Female"]);
    expect(fields.filter((f) => f.widget === "checkbox")).toEqual([]);
  });
  it("never takes a neighbour's question: a block with two fields names neither", () => {
    const { fields } = scan(`<section><div class="application-label">First question</div><textarea name="a1"></textarea><textarea name="a2"></textarea></section>`);
    expect(fields.map((f) => f.label)).toEqual(["First question", "a2"]); // the first by the text right before it
    expect(scan(`<div>${ask("a1", "One")}</div><div>${ask("a2", "Two")}</div>`).fields.map((f) => f.label)).toEqual(["One", "Two"]);
  });
  it("an option is never the question, and a label after the control is not one either", () => {
    const radios = `<div><input type="radio" name="g" id="y"><label for="y">Yes</label></div><div><input type="radio" name="g" id="n"><label for="n">No</label></div>`;
    expect(scan(`<fieldset><label for="nothing">Relocate?</label>${radios}</fieldset>`).fields[0].label).toBe("Relocate?");
    expect(scan(`<fieldset>${radios}</fieldset>`).fields[0].label).not.toBe("No");
    expect(scan(`<div><input name="only"><div class="error-label">Too long</div></div>`).fields[0].label).toBe("only");
  });
  it("hidden text and a button never name a field", () => {
    const { fields } = scan(`<div><label style="display:none">Hidden</label><button type="button" class="label">Press</button><input name="n"></div>`);
    expect(fields[0].label).toBe("n");
  });
  it("aria-label wins over the layout, and the label of a group that holds other fields loses to it", () => {
    expect(scan(`<div><label>Seen</label><input aria-label="Said"></div>`).fields[0].label).toBe("Said");
    const q = (n, text) => `<div><label>${text}</label><input type="radio" name="${n}" value="a"><input type="radio" name="${n}" value="b"></div>`;
    expect(scan(`<fieldset><legend>Survey</legend>${q("g", "Age")}${q("h", "Region")}</fieldset>`).fields.map((f) => f.label)).toEqual(["Age", "Region"]);
    expect(scan(`<div><label>Seen</label><div role="radiogroup" aria-label="Said"><input type="radio" name="g" value="a"></div></div>`).fields[0].label).toBe("Said");
  });
  it("a checkbox with its own label inside a group of buttons stays a field", () => {
    const { fields } = scan(`<div role="group" aria-label="Q"><button type="button">Yes</button><button type="button">No</button><label><input type="checkbox">I agree</label></div>`);
    expect(fields.map((f) => [f.label, f.widget])).toEqual([["Q", "radio"], ["I agree", "checkbox"]]);
  });
});

describe("scanForm skipping", () => {
  it("skips hidden, disabled and readonly inputs", () => {
    const { fields } = scan(`
      <input type="hidden" name="csrf" value="x" aria-label="Hidden thing">
      <input type="text" disabled aria-label="Disabled thing">
      <input type="text" readonly aria-label="Readonly thing">
      <fieldset disabled><input type="text" aria-label="In disabled fieldset"></fieldset>
      <input type="text" aria-label="Visible thing">`);
    expect(fields.map((f) => f.label)).toEqual(["Visible thing"]);
  });
  it("skips aria-hidden ancestors", () => {
    const { fields } = scan(`<div aria-hidden="true"><input aria-label="Shim"></div><input aria-hidden="true" aria-label="Shim 2"><input aria-label="Real">`);
    expect(fields.map((f) => f.label)).toEqual(["Real"]);
  });
  it("skips non-rendered inputs (hidden attribute, inline display none, visibility hidden, stylesheet)", () => {
    const { fields } = scan(`
      <style>.gone { display: none }</style>
      <input aria-label="A" hidden>
      <div hidden><input aria-label="B"></div>
      <input aria-label="C" style="display:none">
      <div style="display: none"><span><input aria-label="D"></span></div>
      <input aria-label="E" style="visibility:hidden">
      <div class="gone"><input aria-label="F"></div>
      <input aria-label="Shown">`);
    expect(fields.map((f) => f.label)).toEqual(["Shown"]);
  });
  it("skips password, submit, button, reset and image inputs", () => {
    const { fields } = scan(`<input type="password" aria-label="Pw"><input type="submit" value="Go"><input type="button" value="B"><input type="reset"><input type="image" alt="x"><input aria-label="Ok">`);
    expect(fields.map((f) => f.label)).toEqual(["Ok"]);
  });
  it("skips readonly and disabled selects and textareas, and disabled buttons", () => {
    const { fields } = scan(`<select disabled aria-label="S"><option>a</option></select><textarea readonly aria-label="T"></textarea><button disabled aria-haspopup="listbox" aria-label="Btn">x</button>`);
    expect(fields).toEqual([]);
  });
});

describe("scanForm file inputs", () => {
  it("includes hidden, display:none and aria-hidden file inputs (the upload is hidden behind a button), but not disabled ones", () => {
    const { fields } = scan(`
      <input type="file" hidden aria-label="Hidden attr">
      <input type="file" style="display:none" aria-label="Display none">
      <div aria-hidden="true"><input type="file" aria-label="Aria hidden"></div>
      <div hidden><input type="file" aria-label="Hidden parent"></div>
      <input type="file" disabled aria-label="Disabled">
      <fieldset disabled><input type="file" aria-label="In disabled fieldset"></fieldset>
      <input type="file" aria-disabled="true" aria-label="Aria disabled">`);
    expect(fields.map((f) => [f.label, f.widget])).toEqual([["Hidden attr", "file"], ["Display none", "file"], ["Aria hidden", "file"], ["Hidden parent", "file"]]);
  });
  it("other hidden-input rules are unchanged: hidden text inputs are still skipped", () => {
    const { fields } = scan(`<input aria-label="T" hidden><input type="file" aria-label="F" hidden><input aria-label="U" style="display:none">`);
    expect(fields.map((f) => f.label)).toEqual(["F"]);
  });
  it("an Ashby-like hidden resume input is a required file field labelled Resume", () => {
    const { fields } = scan(`<div><label for="r">Resume <span>*</span></label><button type="button">Upload File</button><input type="file" id="r" hidden required></div>`);
    expect(fields).toEqual([{ id: "jf-1", label: "Resume", widget: "file", required: true, options: null }]);
  });
});

describe("scanForm ids and labels", () => {
  it("assigns unique sequential data-jf-id values in document order and duplicate labels get distinct ids", () => {
    const { fields, doc } = scan(`<label>Name <input></label><label>Name <input></label><input aria-label="Other">`);
    expect(fields.map((f) => f.id)).toEqual(["jf-1", "jf-2", "jf-3"]);
    expect(fields.map((f) => f.label)).toEqual(["Name", "Name", "Other"]);
    expect([...doc.querySelectorAll("[data-jf-id]")].map((e) => e.getAttribute("data-jf-id"))).toEqual(["jf-1", "jf-2", "jf-3"]);
  });
  it("is stable across scans and discards ids the page supplied or left over", () => {
    const page = scan(`<input data-jf-id="jf-99" aria-label="A"><input data-jf-id="jf-1" aria-label="B"><input aria-label="C">`);
    expect(page.fields.map((f) => f.id)).toEqual(["jf-1", "jf-2", "jf-3"]);
    page.doc.querySelector("[aria-label=A]").setAttribute("hidden", "");
    const again = page.jf.scanForm(page.doc);
    expect(again.map((f) => [f.id, f.label])).toEqual([["jf-1", "B"], ["jf-2", "C"]]);
    expect(page.doc.querySelector("[aria-label=A]").hasAttribute("data-jf-id")).toBe(false);
  });
  it("collapses whitespace and NBSP in labels and strips required markers", () => {
    const { fields } = scan(`<label for="a">  First\n\t  name&nbsp;&nbsp;* </label><input id="a"><label for="b">Phone (required)</label><input id="b">`);
    expect(fields.map((f) => f.label)).toEqual(["First name", "Phone"]);
    expect(fields.map((f) => f.required)).toEqual([true, true]);
  });
  it("strips control and bidi characters from labels", () => {
    const rlo = String.fromCharCode(0x202e);
    const bell = String.fromCharCode(7);
    const zeroWidth = String.fromCharCode(0x200b);
    const { fields } = scan(`<input aria-label="Na${rlo}me${bell} ${zeroWidth}here">`);
    expect(fields[0].label).toBe("Name here");
  });
  it("label sources: aria-labelledby, label for, wrapping label, aria-label, fieldset legend, placeholder", () => {
    const { fields } = scan(`
      <span id="lb">By ref</span>
      <label for="x1">For label</label><input id="x1" aria-labelledby="lb" aria-label="aria">
      <label for="x2">For label 2</label><input id="x2" aria-label="aria 2">
      <label>Wrapping <input aria-label="aria 3"></label>
      <input aria-label="Aria only" placeholder="ph">
      <fieldset><legend>Legend text</legend><input placeholder="ph2"></fieldset>
      <input placeholder="Placeholder only">`);
    expect(fields.map((f) => f.label)).toEqual(["By ref", "For label 2", "Wrapping", "Aria only", "Legend text", "Placeholder only"]);
  });
  it("ignores generic placeholders and falls back to preceding text, then name or id", () => {
    const { fields } = scan(`<p>Tell us why</p><textarea placeholder="Type here..."></textarea><input name="mystery_field">`);
    expect(fields.map((f) => f.label)).toEqual(["Tell us why", "mystery_field"]);
  });
  it("returns plain JSON-serialisable data of the documented shape", () => {
    const { fields } = scan(`<label>First name <input required></label><select aria-label="Country"><option>x</option></select>`);
    expect(JSON.parse(JSON.stringify(fields))).toEqual(fields);
    for (const f of fields) expect(Object.keys(f).sort()).toEqual(["id", "label", "options", "required", "widget"]);
    expect(fields[0]).toEqual({ id: "jf-1", label: "First name", widget: "text", required: true, options: null });
  });
});

describe("scanForm widgets", () => {
  it("select options are captured, collapsed, without the empty-value placeholder", () => {
    const { fields } = scan(`<label for="s">Pick</label><select id="s"><option value="">Select...</option><option value="a">  Alpha&nbsp; one </option><option value="b">Beta</option></select>`);
    expect(fields[0]).toMatchObject({ widget: "select", options: ["Alpha one", "Beta"] });
  });
  it("radio groups produce one field with the group question as label and option labels", () => {
    const { fields, doc } = scan(`
      <fieldset><legend>Sponsorship? *</legend>
        <label><input type="radio" name="sp" value="y"> Yes</label>
        <input type="radio" name="sp" value="n" id="no"><label for="no">No</label>
        <input type="radio" name="sp" value="m" aria-label="Maybe">
      </fieldset>
      <div role="radiogroup" aria-label="Other?"><label><input type="radio" name="o"> A</label><label><input type="radio" name="o"> B</label></div>`);
    expect(fields).toHaveLength(2);
    expect(fields[0]).toMatchObject({ label: "Sponsorship?", widget: "radio", required: true, options: ["Yes", "No", "Maybe"] });
    expect(fields[1]).toMatchObject({ label: "Other?", widget: "radio", options: ["A", "B"] });
    expect(doc.querySelectorAll('[data-jf-id="jf-1"]').length).toBe(3); // every radio of a group shares the field id
  });
  it("same-name radios in different forms are different fields", () => {
    const { fields } = scan(`<form><input type="radio" name="q" aria-label="A"></form><form><input type="radio" name="q" aria-label="B"></form>`);
    expect(fields).toHaveLength(2);
  });
  it("checkbox, file, date and plain inputs map to their widgets", () => {
    const { fields } = scan(`
      <label><input type="checkbox"> Agree</label>
      <input type="file" aria-label="CV">
      <input type="date" aria-label="Start">
      <input type="email" aria-label="Mail"><input type="tel" aria-label="Tel"><input type="number" aria-label="Num">
      <textarea aria-label="Essay"></textarea>`);
    expect(fields.map((f) => [f.label, f.widget])).toEqual([["Agree", "checkbox"], ["CV", "file"], ["Start", "date"], ["Mail", "text"], ["Tel", "text"], ["Num", "text"], ["Essay", "textarea"]]);
  });
  it("role=combobox: wrapper with an inner input is react-select, an input with the role is typeahead", () => {
    const { fields, doc } = scan(`
      <label for="c1">Wrapped</label><div role="combobox"><input id="c1"><input aria-hidden="true" required></div>
      <label for="c2">Direct</label><input id="c2" role="combobox">
      <div role="combobox" aria-label="Bare"></div>`);
    expect(fields.map((f) => [f.label, f.widget])).toEqual([["Wrapped", "react-select"], ["Direct", "typeahead"], ["Bare", "react-select"]]);
    expect(doc.querySelectorAll("[data-jf-id]").length).toBe(3);
  });
  it("role=checkbox elements are checkboxes; a button that opens a menu is unknown, one that opens a list is a dropdown", () => {
    const { fields } = scan(`<div role="checkbox" aria-checked="false" aria-label="Custom"></div><button type="button" aria-haspopup="listbox" aria-label="Menu">Pick</button>`);
    expect(fields.map((f) => [f.label, f.widget])).toEqual([["Custom", "checkbox"], ["Menu", "react-select"]]);
    expect(scan(`<button type="button" aria-haspopup="menu" aria-label="More">x</button><button type="button" aria-haspopup="listbox" aria-label="State">x</button>`).fields.map((f) => f.widget)).toEqual(["unknown", "react-select"]);
  });
  it("date segments (MM / YYYY placeholders) in one group are one date field", () => {
    const { fields, doc } = scan(`<fieldset><legend>Start *</legend><input placeholder="MM" aria-label="Month"><input placeholder="YYYY" aria-label="Year"></fieldset>`);
    expect(fields).toMatchObject([{ id: "jf-1", label: "Start", widget: "date", required: true, options: null }]);
    expect(doc.querySelectorAll('[data-jf-id="jf-1"]').length).toBe(2);
  });
  it("never tags or returns plain buttons and submit controls", () => {
    const { fields, doc } = scan(`<button type="button">Upload</button><button type="submit">Apply now</button><input type="submit" value="Send"><a href="#">Next</a>`);
    expect(fields).toEqual([]);
    expect(doc.querySelectorAll("[data-jf-id]").length).toBe(0);
  });
  it("copes with an empty page and with pathological sizes", () => {
    expect(scan("").fields).toEqual([]);
    const many = Array.from({ length: 700 }, (_, i) => `<input aria-label="F${i}">`).join("");
    expect(scan(many).fields.length).toBeLessThanOrEqual(500);
    const opts = Array.from({ length: 400 }, (_, i) => `<option>O${i}</option>`).join("");
    expect(scan(`<select aria-label="S">${opts}</select>`).fields[0].options.length).toBeLessThanOrEqual(200);
  });
});

describe("scanForm on LinkedIn", () => {
  // The panel's scan is read-only there: the fields are listed, but the page is not tagged (nothing is ever written on that host).
  it.each(["https://www.linkedin.com/jobs/view/1", "https://www.linkedin.com./jobs/view/1"])("%s: lists the fields and writes no attribute", (url) => {
    const page = loadPage(`<!doctype html><body><label>First name <input name="first"></label><input data-jf-id="jf-9" aria-label="Stale"></body>`, { url });
    const before = page.doc.documentElement.outerHTML;
    const fields = page.jf.scanForm(page.doc);
    expect(fields.map((f) => f.label)).toEqual(["First name", "Stale"]);
    expect(page.doc.documentElement.outerHTML).toBe(before);
  });

  it("an ordinary host is still tagged", () => {
    const page = loadPage(`<!doctype html><body><label>First name <input name="first"></label></body>`);
    page.jf.scanForm(page.doc);
    expect(page.doc.querySelector("[data-jf-id]")).not.toBeNull();
  });
});

describe("scanForm field context", () => {
  it("context holds section heading", () => {
    const { fields } = scan(`<form><h3>Work authorization</h3><label>Visa status <input name="v"></label></form>`);
    expect(fields[0].context).toBe("Work authorization");
  });

  it("context uses the nearest preceding heading, legend or role=heading inside the form", () => {
    const { fields } = scan(`<form><h2>Far</h2><div role="heading" aria-level="3">Near</div><label>A <input name="a"></label></form>`);
    expect(fields[0].context).toBe("Near");
    const outside = scan(`<h2>Outside the form</h2><form><label>A <input name="a"></label></form>`).fields;
    expect(outside[0].context).toBeUndefined();
  });

  it("context holds aria-describedby help", () => {
    const { fields } = scan(`<form><label>Salary <input name="s" aria-describedby="h1 h2"></label><p id="h1">Annual, in USD.</p><p id="h2">No commas.</p></form>`);
    expect(fields[0].context).toBe("Annual, in USD. No commas.");
  });

  it("context holds the placeholder after the heading and help, in order", () => {
    const { fields } = scan(`<form><h3>Contact</h3><label>Phone <input name="p" aria-describedby="h" placeholder="+1 555 0100"></label><p id="h">Include country code.</p></form>`);
    expect(fields[0].context).toBe("Contact | Include country code. | +1 555 0100");
  });

  it("context drops text equal to label", () => {
    const { fields } = scan(`<form><h3>Full name</h3><input name="n" placeholder="Full name" aria-label="Full name"></form>`);
    expect(fields[0].label).toBe("Full name");
    expect(fields[0].context).toBeUndefined();
    const partly = scan(`<form><h3>Details</h3><input name="n" placeholder="Details" aria-label="Full name"></form>`).fields;
    expect(partly[0].context).toBe("Details");
  });

  it("context capped at 300", () => {
    const long = "word ".repeat(200);
    const { fields } = scan(`<form><h3>${long}</h3><input name="n" aria-label="Q"></form>`);
    expect(fields[0].context.length).toBeLessThanOrEqual(300);
    expect(fields[0].context.length).toBeGreaterThan(200);
    expect(fields[0].context).not.toMatch(/\s{2}|\n/);
  });

  it("context absent when nothing near", () => {
    const { fields } = scan(`<form><input name="n" aria-label="Q"></form>`);
    expect("context" in fields[0]).toBe(false);
    expect(JSON.parse(JSON.stringify(fields))).toEqual(fields);
  });

  it("hidden help text not used", () => {
    const { fields } = scan(`<form>
      <h3 style="display:none">Hidden heading</h3>
      <label>A <input name="a" aria-describedby="x y z w"></label>
      <p id="x" hidden>hidden attr</p><p id="y" style="display:none">display none</p>
      <p id="z" aria-hidden="true">aria hidden</p><p id="w" style="visibility:hidden">visibility hidden</p>
      <input name="b" aria-label="B" aria-describedby="m"><p id="m">Shown <span style="display:none">secret</span> help</p>
      <input name="c" aria-label="C" aria-describedby="zero"><p id="zero" style="width:0;height:0;overflow:hidden">zero size</p></form>`);
    expect(fields[0].context).toBeUndefined();
    expect(fields[1].context).toBe("Shown help");
    expect(fields[2].context).toBeUndefined();
  });

  it("scanning with context never changes the page", () => {
    const page = loadPage(`<!doctype html><body><form><h3>Heading</h3><input name="n" aria-label="Q" aria-describedby="h"><p id="h">Help</p></form></body>`, { url: "https://www.linkedin.com/jobs/view/1" });
    const before = page.doc.documentElement.outerHTML;
    expect(page.jf.scanForm(page.doc)[0].context).toBe("Heading | Help");
    expect(page.doc.documentElement.outerHTML).toBe(before);
  });
});
