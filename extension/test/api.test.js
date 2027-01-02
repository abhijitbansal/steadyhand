import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, DEFAULT_SERVER, createClient, serverPort, validateServerUrl } from "../src/api.js";

const BASE = "http://127.0.0.1:4827";
const TOKEN = "pair-token-pair-token-pair-token-0000";

function fakeFetch(respond) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  impl.calls = calls;
  return impl;
}
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const headerOf = (init, name) => new Headers(init.headers).get(name);

afterEach(() => vi.useRealTimers());

describe("no GET is ever sent", () => {
  it("every request method is POST, so the browser always attaches the extension Origin", async () => {
    const f = fakeFetch(() => jsonResponse({ ok: true, jobs: [], value: "v", lines: [] }));
    const api = createClient(BASE, TOKEN, f, { createObjectURL: () => "blob:x" });
    await api.ping();
    await api.jobs();
    await api.bind("j", "https://x.test/a");
    await api.fillPlan("j", null, []);
    await api.value("k");
    await api.record({ job: "j" });
    await api.fileBlobUrl("j", "a.pdf").catch(() => undefined);
    expect(f.calls.map((c) => c.init.method)).toEqual(Array(7).fill("POST"));
  });
});

describe("the application link save", () => {
  it("api.bind sends the source word", async () => {
    const f = fakeFetch(() => jsonResponse({ ok: true }));
    const api = createClient(BASE, TOKEN, f);
    await api.bind("j", "https://x.test/a", "extension");
    await api.bind("j", "https://x.test/a");
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ job: "j", url: "https://x.test/a", source: "extension" });
    expect(JSON.parse(f.calls[1].init.body)).toEqual({ job: "j", url: "https://x.test/a" }); // a manual pick stays the owner's
  });
});

describe("createClient", () => {
  it("sends the pair token header on every call", async () => {
    const f = fakeFetch(() => jsonResponse({ ok: true, jobs: [], value: "v", lines: [] }));
    const api = createClient(BASE, TOKEN, f);
    await api.ping();
    await api.jobs();
    await api.bind("acme-ceo", "https://x.test/a");
    await api.fillPlan("acme-ceo", "greenhouse", [{ id: "jf-1", label: "Email", widget: "text", options: null }]);
    await api.value("email");
    await api.record({ job: "acme-ceo" });
    expect(f.calls).toHaveLength(6);
    for (const { init } of f.calls) expect(headerOf(init, "x-jf-pair-token")).toBe(TOKEN);
  });

  it("uses the right method, path and JSON content type", async () => {
    const f = fakeFetch(() => jsonResponse({ ok: true, jobs: [] }));
    const api = createClient(`${BASE}/`, TOKEN, f);
    await api.ping();
    await api.jobs();
    await api.bind("j", "https://x.test/a");
    // ping and jobs are POSTs: Chrome always sends Origin on a POST, but may omit it on a GET (host access to the active tab)
    expect(f.calls.map((c) => [c.init.method, c.url])).toEqual([
      ["POST", `${BASE}/api/ext/ping`], ["POST", `${BASE}/api/ext/jobs`], ["POST", `${BASE}/api/ext/bind`],
    ]);
    expect(f.calls[0].init.body).toBeUndefined();
    expect(headerOf(f.calls[0].init, "content-type")).toBeNull();
    expect(headerOf(f.calls[2].init, "content-type")).toBe("application/json");
    expect(JSON.parse(f.calls[2].init.body)).toEqual({ job: "j", url: "https://x.test/a" });
  });

  it("jobs() returns the jobs array", async () => {
    const api = createClient(BASE, TOKEN, fakeFetch(() => jsonResponse({ jobs: [{ id: "a" }] })));
    expect(await api.jobs()).toEqual([{ id: "a" }]);
  });

  it("fillPlan posts job, ats and fields, and omits a missing ats", async () => {
    const f = fakeFetch(() => jsonResponse([]));
    const api = createClient(BASE, TOKEN, f);
    await api.fillPlan("j", null, [{ id: "jf-1" }]);
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ job: "j", fields: [{ id: "jf-1" }] });
    await api.fillPlan("j", "ashby", []);
    expect(JSON.parse(f.calls[1].init.body)).toEqual({ job: "j", ats: "ashby", fields: [] });
  });

  it("value posts the key only and returns the body", async () => {
    const f = fakeFetch(() => jsonResponse({ value: "secret" }));
    const api = createClient(BASE, TOKEN, f);
    expect(await api.value("salary-expectation")).toEqual({ value: "secret" });
    expect(f.calls[0].url).toBe(`${BASE}/api/ext/value`);
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ key: "salary-expectation" });
  });

  it("maps 403 to ApiError", async () => {
    const api = createClient(BASE, TOKEN, fakeFetch(() => new Response("forbidden", { status: 403 })));
    const error = await api.ping().catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(403);
    expect(error.kind).toBe("http");
  });

  it("ping succeeds only when the body says ok: true (some other local service answering 200 is not the manager)", async () => {
    const answer = createClient(BASE, TOKEN, fakeFetch(() => jsonResponse({ ok: true, version: 1 })));
    await expect(answer.ping()).resolves.toEqual({ ok: true, version: 1 });
    for (const body of [{}, { ok: false }, { ok: "true" }, { version: 1 }, [], "ok", null]) {
      const error = await createClient(BASE, TOKEN, fakeFetch(() => jsonResponse(body))).ping().catch((e) => e);
      expect(error, JSON.stringify(body)).toBeInstanceOf(ApiError);
    }
  });

  it("keeps the missing list on 409", async () => {
    const api = createClient(BASE, TOKEN, fakeFetch(() => jsonResponse({ missing: ["cover.md", "claims.md"] }, 409)));
    const error = await api.record({ job: "j" }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(409);
    expect(error.body.missing).toEqual(["cover.md", "claims.md"]);
  });

  it("keeps the error body on other failures and tolerates a non-JSON body", async () => {
    const a = createClient(BASE, TOKEN, fakeFetch(() => jsonResponse({ error: "key is not valid" }, 400)));
    expect((await a.value("X").catch((e) => e)).body).toEqual({ error: "key is not valid" });
    const b = createClient(BASE, TOKEN, fakeFetch(() => new Response("<html>", { status: 502 })));
    const error = await b.value("x").catch((e) => e);
    expect(error.status).toBe(502);
    expect(error.body).toBeNull();
  });

  it("never follows redirects, never sends cookies, never caches", async () => {
    const f = fakeFetch(() => jsonResponse({ ok: true, version: 1 }));
    await createClient(BASE, TOKEN, f).ping();
    expect(f.calls[0].init.redirect).toBe("error");
    expect(f.calls[0].init.credentials).toBe("omit");
    expect(f.calls[0].init.cache).toBe("no-store");
  });

  it("a redirect (fetch rejects) is a network error, not a crash", async () => {
    const api = createClient(BASE, TOKEN, async () => { throw new TypeError("redirect mode is set to error"); });
    const error = await api.ping().catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
    expect(error.kind).toBe("network");
  });

  it("aborts after 15 seconds", async () => {
    vi.useFakeTimers();
    const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const api = createClient(BASE, TOKEN, hang);
    const pending = api.ping().catch((e) => e);
    await vi.advanceTimersByTimeAsync(14_999);
    let settled = false;
    pending.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const error = await pending;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.kind).toBe("timeout");
  });

  it("refuses a base URL that is not the local server, so the token cannot be sent elsewhere", () => {
    for (const base of ["https://127.0.0.1:4827", "http://evil.test:4827", "http://127.0.0.1", "http://127.0.0.1:4827/x", "http://user:pw@127.0.0.1:4827"]) {
      expect(() => createClient(base, TOKEN, fakeFetch(() => jsonResponse({})))).toThrow();
    }
  });

  it("refuses an empty token", () => {
    expect(() => createClient(BASE, "", fakeFetch(() => jsonResponse({})))).toThrow();
  });

  it("never writes to the console", async () => {
    const spies = ["log", "info", "warn", "error", "debug"].map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const api = createClient(BASE, TOKEN, fakeFetch(() => new Response("no", { status: 403 })));
    await api.ping().catch(() => {});
    await api.value("k").catch(() => {});
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    spies.forEach((spy) => spy.mockRestore());
  });
});

describe("fileBlobUrl", () => {
  it("fetches with the header and returns an object URL for the blob", async () => {
    const created = [];
    const original = URL.createObjectURL;
    URL.createObjectURL = (blob) => { created.push(blob); return "blob:chrome-extension://x/1"; };
    try {
      const f = fakeFetch(() => new Response("%PDF", { status: 200, headers: { "content-type": "application/pdf" } }));
      const api = createClient(BASE, TOKEN, f);
      const url = await api.fileBlobUrl("acme-ceo", "Resume (1).pdf");
      expect(url).toBe("blob:chrome-extension://x/1");
      expect(f.calls[0].url).toBe(`${BASE}/api/ext/file?job=acme-ceo&name=${encodeURIComponent("Resume (1).pdf")}&purpose=view`); // Open is a human reading the file: purpose=view, never upload
      expect(f.calls[0].init.method).toBe("POST");
      expect(headerOf(f.calls[0].init, "x-jf-pair-token")).toBe(TOKEN);
      expect(created).toHaveLength(1);
    } finally {
      URL.createObjectURL = original;
    }
  });

  it("maps a 404 to ApiError", async () => {
    const api = createClient(BASE, TOKEN, fakeFetch(() => new Response("not found", { status: 404 })));
    const error = await api.fileBlobUrl("j", "x.pdf").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(404);
  });
});

describe("uploadFile and linkCheck (Fill and attach)", () => {
  it("uploadFile POSTs purpose=upload with the token and returns the bytes", async () => {
    const f = fakeFetch(() => new Response(new Uint8Array([37, 80, 68, 70]), { status: 200, headers: { "content-type": "application/pdf" } }));
    const api = createClient(BASE, TOKEN, f);
    const bytes = await api.uploadFile("acme-ceo", "Jordan-Example-Resume-Acme.pdf");
    expect([...new Uint8Array(bytes)]).toEqual([37, 80, 68, 70]);
    expect(f.calls[0].url).toBe(`${BASE}/api/ext/file?job=acme-ceo&name=Jordan-Example-Resume-Acme.pdf&purpose=upload`);
    expect(f.calls[0].init.method).toBe("POST");
    expect(headerOf(f.calls[0].init, "x-jf-pair-token")).toBe(TOKEN);
  });

  it("uploadFile keeps the server's refusal (status, code, message, missing list) as an ApiError body", async () => {
    const body = { error: "The documents are not ready for this job.", code: "not-ready", missing: ["resume PDF"] };
    const api = createClient(BASE, TOKEN, fakeFetch(() => jsonResponse(body, 409)));
    const error = await api.uploadFile("j", "Jordan-Example-Resume-Acme.pdf").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect([error.status, error.body]).toEqual([409, body]);
    const plain = createClient(BASE, TOKEN, fakeFetch(() => new Response("not found", { status: 404 })));
    expect((await plain.uploadFile("j", "x").catch((e) => e)).status).toBe(404);
  });

  it("linkCheck posts only the job and returns the answer", async () => {
    const f = fakeFetch(() => jsonResponse({ live: false, reason: "case-study page not live (HTTP 404)" }));
    const api = createClient(BASE, TOKEN, f);
    expect(await api.linkCheck("acme-ceo")).toEqual({ live: false, reason: "case-study page not live (HTTP 404)" });
    expect(f.calls[0].url).toBe(`${BASE}/api/ext/link-check`);
    expect(JSON.parse(f.calls[0].init.body)).toEqual({ job: "acme-ceo" });
  });
});

describe("serverPort", () => {
  it("reads the numeric port from the URL text, port 80 included, and null for anything validateServerUrl refuses", () => {
    expect(serverPort("http://127.0.0.1:4827")).toBe(4827);
    expect(serverPort(" http://127.0.0.1:80/ ")).toBe(80);
    expect(serverPort("http://127.0.0.1:65535")).toBe(65535);
    for (const bad of ["http://127.0.0.1:0", "http://127.0.0.1:65536", "http://localhost:4827", "https://127.0.0.1:4827", "http://127.0.0.1", null, 80]) {
      expect(serverPort(bad), String(bad)).toBeNull();
    }
  });
});

describe("validateServerUrl", () => {
  it("accepts only http on 127.0.0.1 with a port (the server listens on 127.0.0.1 only; localhost is refused)", () => {
    expect(validateServerUrl(DEFAULT_SERVER)).toEqual({ ok: true, url: "http://127.0.0.1:4827" });
    expect(validateServerUrl("http://127.0.0.1:4900/")).toEqual({ ok: true, url: "http://127.0.0.1:4900" });
    expect(validateServerUrl("  http://127.0.0.1:1  ")).toEqual({ ok: true, url: "http://127.0.0.1:1" });
  });
  it.each([
    "", "127.0.0.1:4827", "https://127.0.0.1:4827", "http://127.0.0.1", "http://127.0.0.1:0", "http://127.0.0.1:65536",
    "http://localhost:4827", "http://LOCALHOST:4827", "http://example.com:4827", "http://127.0.0.1.evil.test:4827", "http://localhost.evil.test:4827", "http://[::1]:4827",
    "http://user:pw@127.0.0.1:4827", "http://127.0.0.1:4827/api", "http://127.0.0.1:4827?x=1", "http://127.0.0.1:4827#x",
    "http://0.0.0.0:4827", "http://127.0.0.2:4827", "ftp://127.0.0.1:4827", "http://127.0.0.1:48a7", null, undefined, 42,
  ])("refuses %s", (value) => {
    const result = validateServerUrl(value);
    expect(result.ok).toBe(false);
    expect(typeof result.error).toBe("string");
  });
});

describe("the Find jobs routes", () => {
  it("are POSTs with the pair token; starts, decisions and the page add carry confirm: true, the lists and the cancel do not", async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const api = createClient(BASE, TOKEN, fetchImpl);
    const run = "2026-10-26-find-0a1b2c3d";
    await api.findRun("boards");
    await api.findRun("free", "AI roles");
    await api.findStatus();
    await api.findCancel(run);
    await api.candidates();
    await api.candidateDecide(run, "c1", "accept");
    await api.candidateDecide(run, "c2", "ignore-company", "not a fit");
    await api.pageCandidate({ title: "VP", company: "Acme", url: "https://x.example/a", text: "t" });
    expect(calls.map((c) => [c.init.method, c.url.replace(BASE, "")])).toEqual([
      ["POST", "/api/ext/find-run"], ["POST", "/api/ext/find-run"], ["POST", "/api/ext/run-status"], ["POST", "/api/ext/run-cancel"], ["POST", "/api/ext/candidates"],
      ["POST", "/api/ext/candidate-decide"], ["POST", "/api/ext/candidate-decide"], ["POST", "/api/ext/page-candidate"],
    ]);
    expect(calls.map((c) => JSON.parse(c.init.body))).toEqual([
      { mode: "boards", confirm: true }, { mode: "free", text: "AI roles", confirm: true }, {}, { job: run }, {},
      { run, item: "c1", decision: "accept", confirm: true },
      { run, item: "c2", decision: "ignore-company", reason: "not a fit", confirm: true },
      { title: "VP", company: "Acme", url: "https://x.example/a", text: "t", confirm: true },
    ]);
    for (const { init } of calls) expect(new Headers(init.headers).get("x-jf-pair-token")).toBe(TOKEN);
  });
});

describe("the extension stays 127.0.0.1-only", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  const directives = (policy) => Object.fromEntries(policy.split(";").map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([name, ...sources]) => [name, sources]));

  it.each(["https://127.0.0.1:4827", "http://localhost:4827", "http://[::1]:4827", "http://127.0.0.2:4827"])(
    "validateServerUrl refuses %s (the hosted site and every other host stay out of reach of the pairing token)",
    (value) => {
      expect(validateServerUrl(value).ok).toBe(false);
      expect(() => createClient(value, TOKEN)).toThrow(TypeError);
    },
  );
  it("the extension-page CSP lets connect-src reach http://127.0.0.1:* and nothing else", () => {
    expect(directives(manifest.content_security_policy.extension_pages)["connect-src"]).toEqual(["http://127.0.0.1:*"]);
  });
  it("only a page on 127.0.0.1 may send the extension a message", () => {
    expect(manifest.externally_connectable.matches).toEqual(["http://127.0.0.1/*"]);
  });
});

describe("the apply run", () => {
  it("each call names the run, and only the start says it was confirmed", async () => {
    const f = fakeFetch(() => jsonResponse({ ok: true }));
    const api = createClient(BASE, TOKEN, f);
    await api.applyRun("j");
    await api.applyRunStatus();
    await api.applyRunScan("j", 1, 2, { url: "https://x.test/a", ats: null, fields: [], slots: [] });
    await api.applyRunAnswer("j", 1, 3, [{ id: "jf-1", skip: true }]);
    await api.applyRunState("j", 1, { state: "working", tab: 7, hold: "scan-1" });
    await api.applyRunCancel("j", 1);
    await api.applyRunCancel("j", 1, "tab-closed");
    expect(f.calls.map((c) => [c.url.replace(`${BASE}/api/ext/`, ""), JSON.parse(c.init.body)])).toEqual([
      ["apply-run", { job: "j", confirm: true }],
      ["apply-run-status", {}],
      ["apply-run-scan", { job: "j", n: 1, page: 2, url: "https://x.test/a", ats: null, fields: [], slots: [] }],
      ["apply-run-answer", { job: "j", n: 1, k: 3, answers: [{ id: "jf-1", skip: true }] }],
      ["apply-run-state", { job: "j", n: 1, state: "working", tab: 7, hold: "scan-1" }],
      ["apply-run-cancel", { job: "j", n: 1 }],
      ["apply-run-cancel", { job: "j", n: 1, reason: "tab-closed" }],
    ]);
  });
});
