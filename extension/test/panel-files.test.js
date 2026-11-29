// @vitest-environment jsdom
// Files in one click: Download saves the resume or cover letter under its real name, Show in Finder reveals it in the job folder, and
// Copy path puts the one file's path on the clipboard. Only the two sent-file name patterns get these buttons.
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, json, makeEnv } from "./panel-env.js";

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
const ACME = { ...JOBS[0], materials: [RESUME, COVER_PDF, COVER_TXT, "cover.md", "resume.html"], link_live: true };
const bytes = (_body, parsed) => new Response(new TextEncoder().encode(`bytes of ${parsed.searchParams.get("name")}`), { status: 200, headers: { "content-type": "application/octet-stream" } });

async function mounted(options = {}) {
  const env = makeEnv({ jobs: [ACME], handlers: { "POST /api/ext/file": bytes }, ...options });
  env.app = await env.mount();
  return env;
}
const row = (env, name) => env.q(`[data-role=material][data-name="${name}"]`);
const press = (env, name, action) => click(row(env, name).querySelector(`[data-action=${action}]`));
const downloads = (env) => env.chrome.downloads.download;

describe("Download", () => {
  it("saves the file under its own name, without a Save as dialog, from the upload-gated route", async () => {
    const env = await mounted();
    press(env, RESUME, "download-file");
    await vi.waitFor(() => expect(downloads(env)).toHaveBeenCalledTimes(1));
    const arg = downloads(env).mock.calls[0][0];
    expect(arg.filename).toBe(RESUME);
    expect(arg.saveAs).toBe(false);
    expect(arg.conflictAction).toBe("overwrite"); // a second download keeps the real name, never "name (1).pdf"
    expect(arg.url).toBe(env.urls.created[0]);
    expect(await env.urls.blobs[0].text()).toBe(`bytes of ${RESUME}`);
    const call = env.callsTo("/api/ext/file").at(-1);
    expect(call.search).toBe(`?job=acme-ceo&name=${RESUME}&purpose=upload`);
  });

  it("revokes the object URL afterwards", async () => {
    const env = await mounted();
    press(env, COVER_PDF, "download-file");
    await vi.waitFor(() => expect(downloads(env)).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(env.urls.revoked).toEqual([env.urls.created[0]]));
  });

  it("a PDF is saved as a PDF and the cover text as text", async () => {
    const env = await mounted();
    press(env, RESUME, "download-file");
    await vi.waitFor(() => expect(env.urls.blobs).toHaveLength(1));
    expect(env.urls.blobs[0].type).toBe("application/pdf");
    press(env, COVER_TXT, "download-file");
    await vi.waitFor(() => expect(env.urls.blobs).toHaveLength(2));
    expect(env.urls.blobs[1].type).toBe("text/plain");
  });

  it("a refusal from the gate shows the server's words and downloads nothing", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/file": () => json({ code: "link-not-live", error: "The case-study link is not live yet." }, 409) } });
    press(env, RESUME, "download-file");
    await vi.waitFor(() => expect(env.q("[data-role=material-error]").hidden).toBe(false));
    expect(env.q("[data-role=material-error]").textContent).toBe("The case-study link is not live yet.");
    expect(downloads(env)).not.toHaveBeenCalled();
    expect(env.urls.created).toEqual([]);
  });

  it("a file that is too large says so", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/file": () => json({ code: "too-large" }, 413) } });
    press(env, RESUME, "download-file");
    await vi.waitFor(() => expect(env.q("[data-role=material-error]").hidden).toBe(false));
    expect(env.q("[data-role=material-error]").textContent).toMatch(/too large/i);
    expect(downloads(env)).not.toHaveBeenCalled();
  });

  it("a browser that refuses the download says it could not save the file, and the object URL is let go", async () => {
    const env = await mounted();
    downloads(env).mockRejectedValueOnce(new Error("blocked"));
    press(env, RESUME, "download-file");
    await vi.waitFor(() => expect(env.q("[data-role=material-error]").hidden).toBe(false));
    expect(env.q("[data-role=material-error]").textContent).toBe("Could not save the file.");
    expect(env.urls.revoked).toEqual([env.urls.created[0]]);
  });

  it("only the resume and cover letter files have the three buttons; cover.md and the HTML have Open only", async () => {
    const env = await mounted();
    for (const name of [RESUME, COVER_PDF, COVER_TXT]) {
      expect([...row(env, name).querySelectorAll("button")].map((b) => b.dataset.action)).toEqual(["open-material", "download-file", "reveal-file", "copy-path"]);
    }
    const rest = env.q("details.other-files");
    for (const name of ["cover.md", "resume.html"]) {
      expect([...rest.querySelector(`[data-name="${name}"]`).querySelectorAll("button")].map((b) => b.dataset.action)).toEqual(["open-material"]);
    }
  });
});

describe("Show in Finder", () => {
  it("posts the job and the file name to the reveal route", async () => {
    const env = await mounted();
    press(env, RESUME, "reveal-file");
    await vi.waitFor(() => expect(env.callsTo("/api/ext/reveal")).toHaveLength(1));
    expect(env.callsTo("/api/ext/reveal")[0].body).toEqual({ job: "acme-ceo", name: RESUME });
    expect(env.q("[data-role=material-error]").hidden).toBe(true);
  });

  it("a platform that cannot do it shows the server's own sentence", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/reveal": () => json({ ok: false, code: "unsupported-platform", error: "Show in Finder works on macOS only." }, 501) } });
    press(env, RESUME, "reveal-file");
    await vi.waitFor(() => expect(env.q("[data-role=material-error]").hidden).toBe(false));
    expect(env.q("[data-role=material-error]").textContent).toBe("Show in Finder works on macOS only.");
  });

  it("a manager that does not answer shows a fixed line", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/reveal": () => { throw new TypeError("network"); } } });
    press(env, RESUME, "reveal-file");
    await vi.waitFor(() => expect(env.q("[data-role=material-error]").hidden).toBe(false));
    expect(env.q("[data-role=material-error]").textContent).toMatch(/did not answer/i);
  });
});

describe("Copy path", () => {
  it("writes the path of the one file to the clipboard and does not render it", async () => {
    const env = await mounted();
    press(env, RESUME, "copy-path");
    await vi.waitFor(() => expect(env.written).toEqual([`/Users/me/job-finder/tracker/jobs/acme-ceo/${RESUME}`]));
    expect(env.callsTo("/api/ext/file-path")[0].body).toEqual({ job: "acme-ceo", name: RESUME });
    expect(env.root.textContent).not.toContain("/Users/me");
    expect(JSON.stringify(env.app.state)).not.toContain("/Users/me");
  });

  it("a gate refusal shows the server's words and copies nothing", async () => {
    const env = await mounted({ handlers: { "POST /api/ext/file-path": () => json({ code: "not-ready", error: "This job is not ready: a file is missing." }, 409) } });
    press(env, RESUME, "copy-path");
    await vi.waitFor(() => expect(env.q("[data-role=material-error]").hidden).toBe(false));
    expect(env.q("[data-role=material-error]").textContent).toBe("This job is not ready: a file is missing.");
    expect(env.written).toEqual([]);
  });

  it("a clipboard that is not there is said so", async () => {
    const env = await mounted({ deps: { clipboard: { writeText: async () => { throw new Error("denied"); } } } });
    press(env, RESUME, "copy-path");
    await vi.waitFor(() => expect(env.q("[data-role=material-error]").hidden).toBe(false));
    expect(env.q("[data-role=material-error]").textContent).toMatch(/clipboard/i);
  });
});
