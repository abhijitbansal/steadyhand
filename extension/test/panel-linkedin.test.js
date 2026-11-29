// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, makeEnv } from "./panel-env.js";

// Every button that can write to the page is off on LinkedIn: Fill N exact matches, Overwrite and Fill and attach. The
// scan is read-only and stays. (AGENTS.md: LinkedIn is read-only; the owner applies on the company's own page.)

const LINKEDIN = "https://www.linkedin.com/jobs/view/123/";
const RESUME = "Jordan-Example-Resume-Acme.pdf";
const JOB = { ...JOBS[0], urls: [LINKEDIN], apply_url: LINKEDIN, materials: [RESUME, "Jordan-Example-Cover-Letter-Acme.pdf"], link_live: true };
const HTML = `<!doctype html><body><form>
  <label>First name <input name="first"></label>
  <label>Email <input type="email" name="email"></label>
  <div><label for="resume">Resume/CV</label><input type="file" id="resume"></div>
</form></body>`;

async function scanned() {
  const env = makeEnv({ tabUrl: LINKEDIN, jobs: [JOB], html: HTML });
  const app = await env.mount();
  click(env.q("button[data-action=scan]"));
  await vi.waitFor(() => expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
  return { env, app };
}

const wroteToPage = (env) => env.scripts.some((call) => call.func && /applyPlan|applyAll|attachFile/.test(String(call.func)));

describe("LinkedIn: no write entry point works", () => {
  it("the scan still works (it only reads)", async () => {
    const { env } = await scanned();
    expect(env.callsTo("/api/ext/fillplan")).toHaveLength(1);
  });

  it("the scan changes nothing on the page: no outline script runs, no style, no flag, no tag", async () => {
    const env = makeEnv({ tabUrl: LINKEDIN, jobs: [JOB], html: HTML });
    await env.mount();
    const before = env.page.window.document.documentElement.outerHTML;
    click(env.q("button[data-action=scan]"));
    await vi.waitFor(() => expect(env.qa("[data-role=plan-row]").length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(env.q("button[data-action=scan]").disabled).toBe(false));
    expect(env.scripts.some((call) => call.func && /highlight/.test(String(call.func)))).toBe(false);
    expect(env.page.window.document.documentElement.outerHTML).toBe(before);
  });

  it("Fill N exact matches writes nothing and says why", async () => {
    const { env } = await scanned();
    click(env.q("button[data-action=fill]"));
    await vi.waitFor(() => expect(env.q("[data-role=fill-error]")?.textContent ?? "").toMatch(/LinkedIn/));
    expect(wroteToPage(env)).toBe(false);
    expect(env.pageValue("first")).toBe("");
    expect(env.pageValue("email")).toBe("");
  });

  it("Overwrite writes nothing and says why", async () => {
    const { env, app } = await scanned();
    const id = env.callsTo("/api/ext/fillplan")[0].body.fields[0].id;
    await app.actions.overwrite(id);
    expect(env.q("[data-role=fill-error]").textContent).toMatch(/LinkedIn/);
    expect(wroteToPage(env)).toBe(false);
    expect(env.pageValue("first")).toBe("");
  });

  it("Fill and attach writes nothing, asks for no file and says why", async () => {
    const { env } = await scanned();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-stopped]")).not.toBeNull());
    expect(env.q("[data-role=attach-stopped]").textContent).toMatch(/LinkedIn/);
    expect(wroteToPage(env)).toBe(false);
    expect(env.callsTo("/api/ext/file")).toEqual([]);
  });

  it("linkedin.cn is refused the same way", async () => {
    const url = "https://www.linkedin.cn/jobs/view/9/";
    const env = makeEnv({ tabUrl: url, jobs: [{ ...JOB, urls: [url], apply_url: url }], html: HTML });
    await env.mount();
    click(env.q("button[data-action=fill-attach]"));
    await vi.waitFor(() => expect(env.q("[data-role=attach-stopped]")).not.toBeNull());
    expect(wroteToPage(env)).toBe(false);
  });
});
