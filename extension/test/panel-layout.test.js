// @vitest-environment jsdom
// The panel's layout: one column, five numbered steps in a fixed order, one primary action at a time, a collapsed More,
// and a plain message for each state (not paired, no page, no job matched, documents missing, ready, done).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, json, makeEnv, setChecked } from "./panel-env.js";

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const FORM = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <div><label for="resume">Resume/CV</label><input type="file" id="resume" accept=".pdf,.doc"></div>
  <div><label for="cover">Cover Letter</label><input type="file" id="cover" accept=".pdf,.txt"></div>
</form></body>`;
const TAILORED = { ...JOBS[0], materials: [RESUME, COVER_PDF, "cover.md"], link_live: true };

const steps = (env) => env.qa("section.step").map((section) => `${section.dataset.step} ${section.querySelector("h2").textContent.replace(/^\d/, "")}`);
const primaries = (env) => env.qa("button.primary").map((b) => b.dataset.action);
const upload = (_body, parsed) => new Response(new TextEncoder().encode(parsed.searchParams.get("name")), { status: 200 });

describe("the numbered flow", () => {
  it("a matched job shows 1 Job, 2 Documents, 3 Fill and attach, 4 Review, 5 Record in that order, then More", async () => {
    const env = makeEnv();
    await env.mount();
    expect(steps(env)).toEqual(["1 Job", "2 Documents", "3 Fill and attach", "4 Review", "5 Record"]);
    const order = [...env.root.children].map((node) => node.dataset.role ?? node.dataset.section ?? node.tagName.toLowerCase());
    expect(order[0]).toBe("header");
    expect(order.at(-1)).toBe("more");
    const flow = env.qa("[data-step], details.more").map((node) => node.dataset.step ?? "more");
    expect(flow).toEqual(["1", "2", "3", "4", "5", "more"]);
  });

  it("every step is a section named by its own heading", async () => {
    const env = makeEnv();
    await env.mount();
    for (const section of env.qa("section.step")) {
      const heading = env.q(`#${section.getAttribute("aria-labelledby")}`);
      expect(heading.tagName).toBe("H2");
      expect(section.contains(heading)).toBe(true);
    }
    expect(env.qa("h1")).toHaveLength(1);
  });

  it("no page the panel can read: only step 1, with a plain instruction", async () => {
    const env = makeEnv({ tabUrl: "chrome://extensions/" });
    await env.mount();
    expect(steps(env)).toEqual(["1 Job"]);
    expect(env.q("[data-role=no-page]").textContent).toMatch(/open a job application page/i);
  });

  it("a page that matches no job: step 1 is the picker and nothing else is offered", async () => {
    const env = makeEnv({ tabUrl: "https://apply.unknown-co.example.test/form/77" });
    await env.mount();
    expect(steps(env)).toEqual(["1 Job"]);
    expect(env.q("[data-role=picker]")).not.toBeNull();
    expect(primaries(env)).toEqual([]); // nothing is offered until a job is picked
  });

  it("not paired: the connection form leads, open, with the status in the header, and there are no steps", async () => {
    const env = makeEnv({ paired: false });
    await env.mount();
    expect(steps(env)).toEqual([]);
    expect(env.q("header.panel-head [data-role=status]").textContent).toMatch(/not paired/i);
    const form = env.q("details[data-role=connection]");
    expect(form.open).toBe(true);
    expect(form.closest("details.more")).toBeNull();
    expect(primaries(env)).toEqual(["save"]);
  });

  it("connected: the connection form and the tab manager sit inside the closed More", async () => {
    const env = makeEnv();
    await env.mount();
    const more = env.q("details.more");
    expect(more.open).toBe(false);
    expect(more.contains(env.q("details[data-role=connection]"))).toBe(true);
    expect(more.contains(env.q("[data-role=tabs-section]"))).toBe(true);
    expect(env.q("header.panel-head [data-role=status]").textContent).toMatch(/connected/i);
  });

  it("the server being down shows the message in the header and keeps the form in the main flow", async () => {
    const env = makeEnv({ ping: () => { throw new TypeError("down"); } });
    await env.mount();
    expect(env.q("header.panel-head [data-role=status]").textContent).toContain("jf local is not running");
    expect(env.q("details[data-role=connection]").closest("details.more")).toBeNull();
    expect(env.q("button[data-action=test]")).not.toBeNull();
  });
});

describe("one primary action at a time", () => {
  it("before a fill: Fill and attach", async () => {
    const env = makeEnv();
    await env.mount();
    expect(primaries(env)).toEqual(["fill-attach"]);
    expect(env.q("button[data-action=record]").classList.contains("primary")).toBe(false);
    expect(env.q("button[data-action=scan]").classList.contains("quiet")).toBe(true);
  });

  it("after a fill finishes: Record application takes over and Fill and attach goes plain", async () => {
    const env = makeEnv({ html: FORM, jobs: [TAILORED], handlers: { "POST /api/ext/file": upload } });
    await env.mount();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-done]")).not.toBeNull());
    await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
    expect(primaries(env)).toEqual(["record"]);
    expect(env.q("[data-role=attach-done]").textContent).toBe("Not submitted. Review, then press Submit yourself.");
  });

  it("ticking \"I already submitted\" hands the solid button to Record at once, and a later Scan keeps exactly one", async () => {
    const env = makeEnv();
    await env.mount();
    expect(primaries(env)).toEqual(["fill-attach"]);
    setChecked(env.q("input[name=confirm]"), true);
    expect(primaries(env)).toEqual(["record"]); // no redraw needed: the box keeps focus
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    expect(primaries(env)).toEqual(["record"]);
    setChecked(env.q("input[name=confirm]"), false);
    expect(primaries(env)).toEqual(["fill-attach"]);
  });

  it("an already recorded job: Fill and attach is disabled and not solid, and so is Record", async () => {
    const env = makeEnv({ jobs: [{ ...TAILORED, status: "applied" }] });
    await env.mount();
    const fill = env.q("button[data-action=fill-attach]");
    expect(fill.disabled).toBe(true);
    expect(fill.classList.contains("primary")).toBe(false);
    expect(primaries(env)).toEqual([]);
  });

  it("the Looks submitted banner holds the one primary action while it is up", async () => {
    const env = makeEnv({ html: FORM, jobs: [TAILORED], handlers: { "POST /api/ext/file": upload } });
    await env.mount();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-done]")).not.toBeNull());
    await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
    env.navigate("https://boards.greenhouse.io/acme/jobs/101/confirmation?thanks=1", "Thank you for applying");
    await env.tick();
    await vi.waitFor(() => expect(env.q("[data-role=watch-section]")).not.toBeNull());
    expect(primaries(env)).toEqual(["record-watch"]);
  });
});

describe("quieter details", () => {
  it("More has nothing to hold until the panel is connected, so it is hidden", async () => {
    const unpaired = makeEnv({ paired: false });
    await unpaired.mount();
    expect(unpaired.q("details.more").hidden).toBe(true);
    const paired = makeEnv();
    await paired.mount();
    expect(paired.q("details.more").hidden).toBe(false);
  });

  it("the resume and cover letter lead the file list; every other file waits in a closed details", async () => {
    const env = makeEnv({ jobs: [TAILORED] });
    await env.mount();
    const lead = env.qa("[data-role=materials] > ul [data-role=material]").map((li) => li.dataset.name);
    expect(lead).toEqual([RESUME, COVER_PDF]);
    const other = env.q("[data-role=materials] details.other-files");
    expect(other.open).toBe(false);
    expect(other.querySelector("summary").textContent).toBe("Other files (1)");
    expect([...other.querySelectorAll("[data-role=material]")].map((li) => li.dataset.name)).toEqual(["cover.md"]);
  });

  it("Record keeps the confirmation and the button in view, with the choices and the Details line always on screen (no closed details)", async () => {
    const env = makeEnv();
    await env.mount();
    const details = env.q("[data-role=record-details]");
    expect(details.tagName).toBe("DIV"); // a closed <details> hid the choices and, with them, the answer to "why can I not change it" (2026-11-27)
    for (const name of ["ats", "method", "cover", "requisition"]) expect(details.querySelector(`[name=${name}]`)).not.toBeNull();
    expect(details.querySelector("[data-role=record-details-line]").textContent).toBe("Details: greenhouse, ats, cover letter none");
    expect(details.contains(env.q("input[name=confirm]"))).toBe(false);
    expect(details.contains(env.q("button[data-action=record]"))).toBe(false);
  });

  it("a refused Fill and attach is not a finished one: Fill and attach stays the primary action", async () => {
    const refusal = { status: 409, body: { error: "The case-study link is not live yet. Merge your branch, then press Check again.", code: "link-not-live" } };
    const env = makeEnv({ html: FORM, jobs: [TAILORED], handlers: { "POST /api/ext/file": () => json(refusal.body, refusal.status) } });
    await env.mount();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-refusal]")).not.toBeNull());
    await vi.waitFor(() => expect(env.q("button[data-action=fill-attach]").disabled).toBe(false));
    expect(primaries(env)).toEqual(["fill-attach"]);
  });
});

describe("states of the Documents step", () => {
  it("ready: says so, lists the files, and links to the job in the manager", async () => {
    const env = makeEnv({ jobs: [TAILORED] });
    await env.mount();
    const docs = env.q("[data-role=docs-section]");
    expect(docs.dataset.state).toBe("ready");
    expect(docs.textContent).toContain("Resume and cover letter are ready.");
    expect(env.qa("[data-role=material]").map((li) => li.dataset.name)).toEqual([RESUME, COVER_PDF, "cover.md"]);
    const link = env.q("[data-role=open-manager]");
    expect(link.getAttribute("href")).toBe("http://127.0.0.1:4827/jobs/acme-ceo#documents");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("a resume and no cover letter file: says so instead of claiming both are ready", async () => {
    const env = makeEnv({ jobs: [{ ...TAILORED, materials: [RESUME, "cover.md"] }] });
    await env.mount();
    const docs = env.q("[data-role=docs-section]");
    expect(docs.dataset.state).toBe("resume-only");
    expect(env.q("[data-role=docs-line]").textContent).toBe("Resume ready; cover letter missing.");
    expect(docs.textContent).not.toContain("Resume and cover letter are ready");
  });

  it("a cover letter .txt alone counts as the cover letter file; a tailored job with no resume PDF is missing", async () => {
    const txt = makeEnv({ jobs: [{ ...TAILORED, materials: [RESUME, "Jordan-Example-Cover-Letter-Acme.txt"] }] });
    await txt.mount();
    expect(txt.q("[data-role=docs-section]").dataset.state).toBe("ready");
    const none = makeEnv({ jobs: [{ ...TAILORED, materials: [COVER_PDF] }] });
    await none.mount();
    expect(none.q("[data-role=docs-section]").dataset.state).toBe("missing");
    expect(none.qa("[data-role=docs-missing] li").map((li) => li.textContent)).toEqual(["Resume PDF (Approve documents makes it)"]);
  });

  it("missing: names what is missing and says where to make it", async () => {
    const env = makeEnv({ tabUrl: "https://careers.unknown.example.test/x", local: { urlBindings: {} }, jobs: [{ ...JOBS[1], status: "tailored", apply_url: "https://careers.unknown.example.test/x" }] });
    await env.mount();
    const docs = env.q("[data-role=docs-section]");
    expect(docs.dataset.state).toBe("missing");
    expect(env.qa("[data-role=docs-missing] li").map((li) => li.textContent)).toEqual(["resume.pdf"]);
    expect(docs.textContent).toMatch(/generate and approve them in the manager/i);
  });

  it("a job at pursue is judged by its draft files alone: one of them is an incomplete draft, none is not drafted, all six are a draft", async () => {
    const state = async (materials) => {
      const env = makeEnv({ tabUrl: "https://careers.initech.example.test/apply/9", jobs: [{ ...JOBS[2], materials }] });
      await env.mount();
      return env.q("[data-role=docs-section]").dataset.state;
    };
    expect(await state(["cover.md"])).toBe("draft-incomplete");
    expect(await state(["jd.md"])).toBe("not-drafted");
    expect(await state(["resume.html", "resume.md", "cover.md", "link-intro.txt", "case.yaml", "claims.md"])).toBe("draft");
  });

  it("the link to the manager is built from the paired server and the encoded job id, never from the page", async () => {
    const env = makeEnv({ jobs: [{ ...JOBS[0], id: "acme ceo/../x" }] });
    await env.mount();
    expect(env.q("[data-role=open-manager]").getAttribute("href")).toBe("http://127.0.0.1:4827/jobs/acme%20ceo%2F..%2Fx#documents");
  });
});

describe("Review", () => {
  it("before anything runs it says what to do first; after a scan it counts what needs the applicant", async () => {
    const env = makeEnv();
    await env.mount();
    expect(env.q("[data-role=review-lead]").textContent).toMatch(/nothing to review yet/i);
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    expect(env.q("[data-role=review-lead]").textContent).toBe("3 answers need you.");
    const review = env.q("[data-role=review-section]");
    expect(review.contains(env.q("[data-role=plan]"))).toBe(true);
    expect(env.q("[data-section=fill]").contains(env.q("[data-role=plan]"))).toBe(false);
    expect(review.querySelector("[data-plan-action=copy] button[data-action=copy]")).not.toBeNull();
  });

  it("a refused run: the \"Not submitted\" line is neutral, not the green notice, and there is no next-step hint", async () => {
    const env = makeEnv({ html: FORM, jobs: [TAILORED], handlers: { "POST /api/ext/file": () => json({ error: "The case-study link is not live yet.", code: "link-not-live" }, 409) } });
    await env.mount();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-refusal]")).not.toBeNull());
    const line = env.q("[data-role=attach-done]");
    expect(line.classList.contains("notice")).toBe(false);
    expect(line.classList.contains("meta")).toBe(true);
    expect(env.q("[data-role=attach-next-step]")).toBeNull();
  });

  it("the summary's \"Need you N\" and Review's \"N answers need you\" agree, upload fields left alone included", async () => {
    const photo = `${FORM.replace("</form>", '<div><label for="photo">Photo</label><input type="file" id="photo"></div></form>')}`;
    const env = makeEnv({ html: photo, jobs: [TAILORED], handlers: { "POST /api/ext/file": upload } });
    await env.mount();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-summary]")).not.toBeNull());
    const need = Number(/Need you (\d+)/.exec(env.q("[data-role=attach-summary]").textContent)[1]);
    expect(need).toBeGreaterThan(0);
    expect(env.q("[data-role=review-lead]").textContent).toBe(`${need} ${need === 1 ? "answer needs" : "answers need"} you.`);
  });

  it("an upload field the extension left alone is listed in Review, not under Fill and attach", async () => {
    const env = makeEnv({ html: `${FORM.replace("</form>", '<div><label for="photo">Photo</label><input type="file" id="photo"></div></form>')}`, jobs: [TAILORED], handlers: { "POST /api/ext/file": upload } });
    await env.mount();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-done]")).not.toBeNull());
    expect(env.q("[data-role=review-section]").contains(env.q("[data-role=attach-review]"))).toBe(true);
    expect(env.q("[data-role=fill-section]").contains(env.q("[data-role=attach-review]"))).toBe(false);
  });
});

describe("hit areas and tokens", () => {
  it("the panel's own stylesheet uses the shared tokens, the 44px hit area and no layout animation", async () => {
    const css = readFileSync(join(import.meta.dirname, "..", "src", "panel.css"), "utf8");
    expect(css).toContain("--hit: 44px");
    expect(css).toMatch(/button\s*\{[^}]*min-height: var\(--hit\)/);
    expect(css).toMatch(/:focus-visible/);
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
    expect(css).not.toMatch(/transition:[^;]*\b(width|height|top|left|margin|padding)\b/);
    expect(css).not.toMatch(/@import|@font-face|fonts\.googleapis/);
  });

  it("the file Open buttons and the Copy buttons are 44px targets, not 36px", async () => {
    const css = readFileSync(join(import.meta.dirname, "..", "src", "panel.css"), "utf8");
    expect(css).toMatch(/\.files button\s*\{[^}]*min-height: var\(--hit\)/);
    expect(css).toMatch(/\.copy button\s*\{[^}]*min-height: var\(--hit\)/);
    expect(css).not.toMatch(/min-height:\s*(3\d)px/);
  });

  it("the page markup loads the stylesheet and nothing from the network", async () => {
    const html = readFileSync(join(import.meta.dirname, "..", "src", "panel.html"), "utf8");
    expect(html).toContain('href="panel.css"');
    expect(html).not.toMatch(/https?:\/\//);
  });
});

// jsdom lays nothing out, so this pins the two rules the layout depends on; a real render is the proof (shot at 376px).
describe("a file row with several buttons", () => {
  const css = readFileSync(join(import.meta.dirname, "..", "src", "panel.css"), "utf8");
  const rule = (selector) => css.split("\n").find((line) => line.startsWith(`${selector} {`)) ?? "";

  it("wraps, and gives a resume or cover letter name its own line so its four buttons cannot squeeze it", () => {
    expect(rule(".files li")).toContain("flex-wrap: wrap");
    expect(rule(".files li:has([data-action=download-file]) .name")).toContain("flex-basis: 100%");
  });
});
