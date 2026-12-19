// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { JOBS, click, json, makeEnv, setValue } from "./panel-env.js";
import { bindingKey } from "../src/match.js";

describe("matched job", () => {
  it("shows company, title and how it matched; no picker", async () => {
    const env = makeEnv();
    await env.mount();
    const header = env.q("[data-role=job-header]");
    expect(header.textContent).toContain("Acme");
    expect(header.textContent).toContain("CEO");
    expect(env.q("[data-role=match-how]").textContent).toMatch(/apply url/i);
    expect(env.q("[data-role=picker]")).toBeNull();
  });

  it("a manual pick stored for this URL wins over matching (a binding keyed the old way, path only, still reads for a URL without a query)", async () => {
    const env = makeEnv({ tabUrl: "https://careers.initech.example.test/apply/9#top", local: { urlBindings: { "https://careers.initech.example.test/apply/9": "globex-cto" } } });
    await env.mount();
    expect(env.q("[data-role=job-header]").textContent).toContain("Globex");
    expect(env.q("[data-role=match-how]").textContent).toMatch(/your pick/i);
  });

  it("no tab URL the panel can read: says so, no picker", async () => {
    const env = makeEnv({ tabUrl: "chrome://extensions/" });
    await env.mount();
    expect(env.q("[data-role=job-header]")).toBeNull();
    expect(env.q("[data-role=no-page]")).not.toBeNull();
  });
});

describe("opening a job in the manager", () => {
  const other = { id: 21, windowId: 8, url: "https://careers.initech.example.test/apply/9", title: "Initech" };

  it("the matched job's name opens its manager page in a new tab", async () => {
    const env = makeEnv();
    await env.mount();
    const link = env.q("[data-role=job-header] a[data-role=job-link]");
    expect(link.getAttribute("href")).toBe("http://127.0.0.1:4827/jobs/acme-ceo");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.textContent).toContain("Acme");
    expect(link.textContent).toContain("CEO");
  });

  it("how the job matched stays outside the link", async () => {
    const env = makeEnv();
    await env.mount();
    expect(env.q("[data-role=job-link]").textContent).not.toMatch(/apply url/i);
  });

  it("the job id is encoded, so a strange id cannot change the path", async () => {
    const strange = { ...JOBS[0], id: "acme ceo/../x" };
    const env = makeEnv({ jobs: [strange, ...JOBS.slice(1)] });
    await env.mount();
    expect(env.q("[data-role=job-link]").getAttribute("href")).toBe("http://127.0.0.1:4827/jobs/acme%20ceo%2F..%2Fx");
  });

  it("picking a job still asks to confirm, and offers its manager page beside that", async () => {
    const env = makeEnv({ tabUrl: "https://careers.unknown-co.example.test/jobs/1" });
    await env.mount();
    click(env.q('[data-role=pick-item][data-job="globex-cto"]'));
    expect(env.q("[data-role=pick-confirm]")).not.toBeNull();
    const link = env.q("[data-role=pick-confirm] a[data-role=pick-manager-link]");
    expect(link.getAttribute("href")).toBe("http://127.0.0.1:4827/jobs/globex-cto");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("the manager's own tab is not treated as an application page: no picker and no Add this page", async () => {
    const env = makeEnv({ tabUrl: "http://127.0.0.1:4827/jobs/acme-ceo" });
    await env.mount();
    expect(env.q("[data-role=picker]")).toBeNull();
    expect(env.q("[data-role=add-page]")).toBeNull();
    expect(env.q("[data-role=manager-page]")).not.toBeNull();
  });

  it("a page on another loopback port is still an ordinary page", async () => {
    const env = makeEnv({ tabUrl: "http://127.0.0.1:9999/jobs/1" });
    await env.mount();
    expect(env.q("[data-role=manager-page]")).toBeNull();
    expect(env.q("[data-role=picker]")).not.toBeNull();
  });

  it("each application tab row has its own manager link, and the row still focuses the tab", async () => {
    const env = makeEnv({ extraTabs: [other] });
    await env.mount();
    const links = env.qa("[data-role=tab-manager-link]");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["http://127.0.0.1:4827/jobs/acme-ceo", "http://127.0.0.1:4827/jobs/initech-vp"]);
    expect(links[1].getAttribute("target")).toBe("_blank");
    click(env.qa("[data-role=tab-row]")[1]);
    await vi.waitFor(() => expect(env.chrome.tabs.update).toHaveBeenCalledWith(21, { active: true }));
  });
});

describe("picks on query-id URLs", () => {
  const base = "https://careers.unknown-co.example.test/jobs";
  it("a pick for ?gh_jid=123 does not claim ?gh_jid=456", async () => {
    const env = makeEnv({ tabUrl: `${base}?gh_jid=456`, local: { urlBindings: { [bindingKey(`${base}?gh_jid=123`)]: "globex-cto" } } });
    await env.mount();
    expect(env.q("[data-role=job-header]")).toBeNull();
    expect(env.q("[data-role=picker]")).not.toBeNull();
  });
  it("the same id with tracking params still finds the pick", async () => {
    const env = makeEnv({ tabUrl: `${base}?gh_jid=123&utm_source=x`, local: { urlBindings: { [bindingKey(`${base}?gh_jid=123`)]: "globex-cto" } } });
    await env.mount();
    expect(env.q("[data-role=job-header]").textContent).toContain("Globex");
  });
  it("an old path-only binding is NOT used for a URL that has a query", async () => {
    const env = makeEnv({ tabUrl: `${base}?gh_jid=123`, local: { urlBindings: { [base]: "globex-cto" } } });
    await env.mount();
    expect(env.q("[data-role=job-header]")).toBeNull();
  });
});

describe("unmatched page: picker", () => {
  const url = "https://apply.unknown-co.example.test/form/77?step=2#top";
  const key = bindingKey(url);

  it("lists jobs by company and title, searchable", async () => {
    const env = makeEnv({ tabUrl: url });
    await env.mount();
    expect(env.q("[data-role=job-header]")).toBeNull();
    expect(env.qa("[data-role=pick-item]")).toHaveLength(3);
    setValue(env.q("input[name=search]"), "init");
    await vi.waitFor(() => expect(env.qa("[data-role=pick-item]")).toHaveLength(1));
    expect(env.q("[data-role=pick-item]").textContent).toContain("Initech");
    expect(env.q("[data-role=pick-item]").textContent).toContain("VP Engineering");
  });

  it("the confirm box opens right under the job that was pressed, and moves with the next pick", async () => {
    const env = makeEnv({ tabUrl: url });
    await env.mount();
    const item = (job) => env.q(`[data-role=pick-item][data-job="${job}"]`);
    click(item("globex-cto"));
    expect(item("globex-cto").nextElementSibling?.querySelector("button[data-action=confirm-pick]") ?? null).not.toBeNull();
    expect(item("globex-cto").getAttribute("aria-expanded")).toBe("true");
    click(item("acme-ceo"));
    expect(env.qa("[data-role=pick-confirm]")).toHaveLength(1);
    expect(item("acme-ceo").parentElement.querySelector("[data-role=pick-confirm]")).not.toBeNull();
    expect(item("globex-cto").getAttribute("aria-expanded")).toBe("false");
    click(env.q("button[data-action=cancel-pick]"));
    expect(env.q("[data-role=pick-confirm]")).toBeNull();
    expect(item("acme-ceo").getAttribute("aria-expanded")).toBe("false");
  });

  it("pressing a job scrolls its confirm box into view, and a search keeps the box with its job", async () => {
    const env = makeEnv({ tabUrl: url });
    await env.mount();
    const scrolled = [];
    HTMLElement.prototype.scrollIntoView = function scrollIntoView() { scrolled.push(this.dataset.role); };
    click(env.q('[data-role=pick-item][data-job="globex-cto"]'));
    expect(scrolled).toEqual(["pick-confirm"]);
    setValue(env.q("input[name=search]"), "glob");
    await vi.waitFor(() => expect(env.qa("[data-role=pick-item]")).toHaveLength(1));
    expect(env.q("[data-role=pick-item]").parentElement.querySelector("[data-role=pick-confirm]")).not.toBeNull();
    expect(scrolled).toEqual(["pick-confirm"]);
    delete HTMLElement.prototype.scrollIntoView;
  });

  it("job without an apply_url: the pick asks, then binds the normalised URL on the server and stores the pick locally", async () => {
    const env = makeEnv({ tabUrl: url });
    await env.mount();
    click(env.qa("[data-role=pick-item]").find((el) => el.textContent.includes("Globex")));
    expect(env.callsTo("/api/ext/bind")).toEqual([]);
    expect(env.q("[data-role=pick-confirm]").textContent).toMatch(/apply url/i);
    click(env.q("button[data-action=confirm-pick]"));
    await vi.waitFor(() => expect(env.callsTo("/api/ext/bind")).toHaveLength(1));
    expect(env.callsTo("/api/ext/bind")[0].body).toEqual({ job: "globex-cto", url: "https://apply.unknown-co.example.test/form/77?step=2" });
    await vi.waitFor(() => expect(env.local.data.urlBindings).toEqual({ [key]: "globex-cto" }));
    await vi.waitFor(() => expect(env.q("[data-role=job-header]").textContent).toContain("Globex"));
  });

  it("job that already has an apply_url: stores the pick locally and never calls bind", async () => {
    const env = makeEnv({ tabUrl: url });
    await env.mount();
    click(env.qa("[data-role=pick-item]").find((el) => el.textContent.includes("Acme")));
    expect(env.q("[data-role=pick-confirm]").textContent).toMatch(/only on this browser|not change/i);
    click(env.q("button[data-action=confirm-pick]"));
    await vi.waitFor(() => expect(env.local.data.urlBindings).toEqual({ [key]: "acme-ceo" }));
    expect(env.callsTo("/api/ext/bind")).toEqual([]);
    await vi.waitFor(() => expect(env.q("[data-role=job-header]").textContent).toContain("Acme"));
  });

  it("a failed bind keeps the local pick and says the server did not take it", async () => {
    const env = makeEnv({ tabUrl: url, handlers: { "POST /api/ext/bind": () => new Response("{\"error\":\"x\"}", { status: 502, headers: { "content-type": "application/json" } }) } });
    await env.mount();
    click(env.qa("[data-role=pick-item]").find((el) => el.textContent.includes("Globex")));
    click(env.q("button[data-action=confirm-pick]"));
    await vi.waitFor(() => expect(env.q("[data-role=pick-error]")).not.toBeNull());
    expect(env.q("[data-role=pick-error]").textContent).toMatch(/apply url/i);
    expect(env.local.data.urlBindings).toEqual({ [key]: "globex-cto" });
  });
});

describe("materials", () => {
  it("lists the job's materials; Open fetches with the token, opens the blob in a tab, and revokes it", async () => {
    const env = makeEnv();
    await env.mount();
    const rows = env.qa("[data-role=material]");
    expect(rows.map((r) => r.dataset.name)).toEqual(["Jordan-Example-Resume-Acme.pdf", "cover.md"]);
    click(rows[0].querySelector("button[data-action=open-material]"));
    await vi.waitFor(() => expect(env.chrome.tabs.create).toHaveBeenCalledTimes(1));
    const request = env.callsTo("/api/ext/file")[0];
    expect(request.search).toBe(`?job=acme-ceo&name=${encodeURIComponent("Jordan-Example-Resume-Acme.pdf")}&purpose=view`);
    expect(request.headers.get("x-jf-pair-token")).toBeTruthy();
    expect(env.chrome.tabs.create).toHaveBeenCalledWith({ url: env.urls.created[0] });
    await vi.waitFor(() => expect(env.urls.revoked).toEqual([env.urls.created[0]]));
  });

  it("a missing file shows an error, not a crash", async () => {
    const env = makeEnv({ handlers: { "POST /api/ext/file": () => new Response("not found", { status: 404 }) } });
    await env.mount();
    click(env.q("button[data-action=open-material]"));
    await vi.waitFor(() => expect(env.q("[data-role=material-error]")).not.toBeNull());
    expect(env.chrome.tabs.create).not.toHaveBeenCalled();
  });
});

describe("tab manager", () => {
  const other = { id: 21, windowId: 8, url: "https://careers.initech.example.test/apply/9", title: "Initech" };
  const stranger = { id: 22, windowId: 8, url: "https://news.example.test/", title: "News" };

  it("lists only tabs matched to a job, with state, and the current tab's job", async () => {
    const env = makeEnv({ extraTabs: [other, stranger] });
    await env.mount();
    const rows = env.qa("[data-role=tab-row]");
    expect(rows.map((r) => r.dataset.tabId)).toEqual(["11", "21"]);
    expect(rows[0].textContent).toMatch(/Acme/);
    expect(rows[0].textContent).toMatch(/not started/i);
  });

  it("clicking a row focuses that tab and its window", async () => {
    const env = makeEnv({ extraTabs: [other] });
    await env.mount();
    click(env.qa("[data-role=tab-row]")[1]);
    await vi.waitFor(() => expect(env.chrome.tabs.update).toHaveBeenCalledWith(21, { active: true }));
    expect(env.chrome.windows.update).toHaveBeenCalledWith(8, { focused: true });
  });

  it("an applied job shows applied", async () => {
    const jobs = JOBS.map((j) => (j.id === "initech-vp" ? { ...j, status: "applied" } : j));
    const env = makeEnv({ jobs, extraTabs: [other] });
    await env.mount();
    expect(env.qa("[data-role=tab-row]")[1].textContent).toMatch(/applied/i);
  });

  it("re-renders when the active tab changes", async () => {
    const env = makeEnv({ extraTabs: [other] });
    await env.mount();
    env.tab.url = other.url;
    env.chrome.tabs.onActivated.emit({ tabId: 11 });
    await vi.waitFor(() => expect(env.q("[data-role=job-header]").textContent).toContain("Initech"));
  });
});

describe("bind reports a validate problem", () => {
  const url = "https://apply.unknown-co.example.test/form/77";
  it("warns when the server's validate run found problems, and still keeps the pick", async () => {
    const env = makeEnv({ tabUrl: url, handlers: { "POST /api/ext/bind": () => json({ ok: true, validate: 1, lines: ["1 problem(s)"] }) } });
    await env.mount();
    click(env.qa("[data-role=pick-item]").find((el) => el.textContent.includes("Globex")));
    click(env.q("button[data-action=confirm-pick]"));
    await vi.waitFor(() => expect(env.q("[data-role=pick-error]")).not.toBeNull());
    expect(env.q("[data-role=pick-error]").textContent).toContain("jf validate reported findings: run uv run jf validate");
    expect(env.local.data.urlBindings).toEqual({ [bindingKey(url)]: "globex-cto" });
  });
  it("no warning when validate is clean", async () => {
    const env = makeEnv({ tabUrl: url });
    await env.mount();
    click(env.qa("[data-role=pick-item]").find((el) => el.textContent.includes("Globex")));
    click(env.q("button[data-action=confirm-pick]"));
    await vi.waitFor(() => expect(env.q("[data-role=job-header]")).not.toBeNull());
    expect(env.q("[data-role=pick-error]")).toBeNull();
  });
});

describe("the picker's title hint", () => {
  const unknown = "https://abcd.fa.us2.oraclecloud.test/apply/section/1";

  it("puts the job whose title the tab shows first, marked, and picks nothing by itself", async () => {
    const env = makeEnv({ tabUrl: unknown });
    env.tab.title = "VP Engineering | Careers";
    await env.mount();
    expect(env.q("[data-role=job-header]")).toBeNull();
    expect(env.q("[data-role=pick-confirm]")).toBeNull();
    const first = env.qa("[data-role=pick-item]")[0];
    expect(first.getAttribute("data-job")).toBe("initech-vp");
    expect(first.querySelector("[data-role=pick-hint]").textContent).toBe("Title matches this tab");
    expect(env.qa("[data-role=pick-hint]")).toHaveLength(1);
    expect(env.qa("[data-role=pick-item]")).toHaveLength(JOBS.length);
  });

  it("shows no hint when the tab's title names no job, and a search still filters the list", async () => {
    const env = makeEnv({ tabUrl: unknown });
    env.tab.title = "Careers";
    await env.mount();
    expect(env.q("[data-role=pick-hint]")).toBeNull();
    setValue(env.q("input[name=search]"), "globex");
    expect(env.qa("[data-role=pick-item]").map((item) => item.getAttribute("data-job"))).toEqual(["globex-cto"]);
  });
});
