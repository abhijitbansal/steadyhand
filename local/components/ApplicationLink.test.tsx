import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ActionScope } from "@local/components/action-scope";
import { ApplicationLink, ApplicationLinkView, ORIGIN_TEXT, UNKNOWN_ORIGIN, type ApplicationLinkJob } from "@local/components/ApplicationLink";
import { findAll, findOne } from "@local/components/tree-support";
import { APPLY_URL_SOURCES } from "@local/lib/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

const POSTING = "https://jobs.example.test/acme/1";
const FOUND = "https://careers.example.test/found?gh_jid=7";
const base: ApplicationLinkJob = {
  id: "2026-10-12-acme-ai-vp-engineering", company: "Acme", status: "pursue", next_action: null, next_action_due: null,
  apply_url: null, apply_url_source: null, apply_url_suggested: null, urls: [POSTING],
};
const render = (over: Partial<ApplicationLinkJob> = {}) =>
  renderToStaticMarkup(<ActionScope csrf="csrf-value"><ApplicationLink job={{ ...base, ...over }} /></ActionScope>);
const text = (html: string) => html.replace(/<!-- -->/g, "");
const noop = () => undefined;
const view = (over: Partial<ApplicationLinkJob> = {}, open = false) =>
  ApplicationLinkView({ job: { ...base, ...over }, pending: false, open, onOpenChange: noop, onConfirm: noop, form: <form data-testid="stub-form" /> });

const LINKEDIN = "https://www.linkedin.com/jobs/view/123";
const YES = { available: true, reason: null, hint: null };
const renderWith = (over: Partial<ApplicationLinkJob>, findLink?: { csrf: string; availability: typeof YES }) =>
  text(renderToStaticMarkup(<ActionScope csrf="csrf-value"><ApplicationLink job={{ ...base, ...over }} findLink={findLink} /></ActionScope>));

describe("Application link: Find application link and a withheld posting link", () => {
  it("a LinkedIn-only job offers Find application link, the same button the queue card has", () => {
    const html = renderWith({ urls: [LINKEDIN] }, { csrf: "tok", availability: YES });
    expect(html).toContain('data-testid="find-link"');
    expect(html).toContain(">Find application link<");
    expect(html).toContain('data-testid="application-find-link"');
  });

  it("no other job offers it: a usable link, a posting on the company site, no link at all, or a page that offered no search", () => {
    const findLink = { csrf: "tok", availability: YES };
    expect(renderWith({ urls: [POSTING] }, findLink)).not.toContain("find-link");
    expect(renderWith({ urls: [], apply_url: FOUND, apply_url_source: "owner" }, findLink)).not.toContain("find-link");
    expect(renderWith({ urls: [] }, findLink)).not.toContain("find-link");
    expect(renderWith({ urls: [LINKEDIN] })).not.toContain("find-link");
  });

  it("passes a withheld link to the search button as a result, so no miss is claimed beside the withheld note", () => {
    const tree = ApplicationLinkView({ job: { ...base, urls: [LINKEDIN], links_withheld: true }, pending: false, open: false, onOpenChange: noop, onConfirm: noop, form: <form />, findLink: { csrf: "tok", availability: YES } });
    expect(findOne(tree, (el) => el.props.job === base.id && "suggested" in el.props).props.suggested).toBe(true);
  });

  it("says a posting link was withheld when the job carries the flag, and not otherwise", () => {
    const html = renderWith({ urls: [], links_withheld: true });
    expect(html).toContain("A posting link was withheld because it holds text the exports refuse.");
    expect(html).toContain('data-testid="application-link-withheld"');
    expect(renderWith({ urls: [POSTING], links_withheld: false })).not.toContain("withheld");
    expect(renderWith({ urls: [POSTING] })).not.toContain("withheld");
  });
});

describe("Application link: the link Apply opens and where it came from", () => {
  it("derived from the posting: shows the posting URL with 'from the posting' and the form behind Change link", () => {
    const html = text(render());
    expect(html).toContain("Apply opens:");
    expect(html).toContain(POSTING);
    expect(html).toContain("from the posting");
    expect(html).toMatch(/<details class="lm-change"[^>]*><summary>Change link<\/summary>/);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it("derived link shows the form URL the button will open, not the bare posting URL", () => {
    const ashby = "https://jobs.ashbyhq.com/acme/0b6c8d3e-1a2b-4c5d-8e9f-0a1b2c3d4e5f";
    const html = text(render({ urls: [ashby] }));
    expect(html).toContain(`${ashby}/application`);
  });

  it("skips LinkedIn postings when it derives the link", () => {
    const html = text(render({ urls: ["https://www.linkedin.com/jobs/view/1", POSTING] }));
    expect(html).toContain(POSTING);
    expect(html).not.toContain("linkedin.com");
  });

  it("owner-set link: shows the stored link and 'set by you'", () => {
    const html = text(render({ apply_url: FOUND, apply_url_source: "owner" }));
    expect(html).toContain(FOUND);
    expect(html).toContain("set by you");
    expect(html).not.toContain("from the posting");
  });

  it("words every origin the field can hold, and nothing else", () => {
    expect(Object.keys(ORIGIN_TEXT).sort()).toEqual([...APPLY_URL_SOURCES].sort());
    expect(ORIGIN_TEXT).toMatchObject({
      posting: "from the posting", submission: "recorded at submission", owner: "set by you",
      extension: "saved by the browser panel", search: "found by search, confirmed by you",
    });
  });

  it("a stored link with no recorded origin says 'unknown origin', never 'set by you'", () => {
    const html = text(render({ apply_url: FOUND, apply_url_source: null }));
    expect(html).toContain(UNKNOWN_ORIGIN);
    expect(UNKNOWN_ORIGIN).toBe("unknown origin");
    expect(html).not.toContain("set by you");
  });

  it("a stored link that is not a usable web URL falls back to the posting and says so", () => {
    const html = text(render({ apply_url: "ftp://files.example.test/x", apply_url_source: "owner" }));
    expect(html).toContain(POSTING);
    expect(html).toContain("from the posting");
    expect(html.match(/Apply opens:.*?<\/p>/)?.[0]).not.toContain("ftp://"); // the form may still hold the stored text, to correct it
  });

  it("suggestion pending: 'Found by search, please check' with Confirm and Change, and the suggestion is shown as text", () => {
    const html = text(render({ apply_url_suggested: FOUND }));
    expect(html).toContain("Found by search, please check");
    expect(html).toContain(FOUND);
    expect(html).toContain(">Confirm<");
    expect(html).toContain(">Change<");
    expect(html).toContain("Apply opens:"); // the posting link the button opens meanwhile
  });

  it("the suggested https link is a link that opens in a new tab, with Confirm and Change kept", () => {
    const html = text(render({ apply_url_suggested: FOUND }));
    const anchor = html.match(/<a [^>]*data-testid="application-link-suggested-link"[^>]*>/)?.[0] ?? "";
    expect(anchor).toContain(`href="${FOUND}"`);
    expect(anchor).toContain('target="_blank"');
    expect(anchor).toContain('rel="noopener noreferrer"');
    expect(html).toContain(">Confirm<");
    expect(html).toContain(">Change<");
  });

  it("a suggestion that is not an https address (javascript:, data:, http:, junk) is plain text, never an anchor", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "http://careers.example.test/found", "not a url"]) {
      const html = text(render({ apply_url_suggested: bad }));
      const block = html.match(/data-testid="application-link-suggestion".*?<\/div><\/div>/)?.[0] ?? "";
      expect(block, bad).toContain("Found by search, please check");
      expect(block, bad).not.toContain("<a ");
      expect(block, bad).not.toContain("href=");
    }
  });

  it("the link Apply opens is a link for an http or https address, with the same attributes", () => {
    const https = text(render({ apply_url: FOUND, apply_url_source: "owner" }));
    expect(https).toMatch(/<a [^>]*data-testid="application-link-open-link"[^>]*href="https:\/\/careers\.example\.test\/found\?gh_jid=7"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
    const http = text(render({ apply_url: "http://careers.example.test/x", apply_url_source: "owner" }));
    expect(http).toContain('data-testid="application-link-open-link"');
    expect(http).toContain('href="http://careers.example.test/x"');
  });

  it("no suggestion block once a link is stored", () => {
    const html = text(render({ apply_url: POSTING, apply_url_source: "owner", apply_url_suggested: FOUND }));
    expect(html).not.toContain("Found by search, please check");
  });

  it("LinkedIn-only: no 'Apply opens' line, the form is open and carries the LinkedIn wording", () => {
    const html = text(render({ urls: ["https://www.linkedin.com/jobs/view/1234567890"] }));
    expect(html).not.toContain("Apply opens:");
    expect(html).toMatch(/<details class="lm-change"[^>]*\sopen/);
    expect(html).toContain("This job was found through LinkedIn only. Paste the company&#x27;s application link.");
    expect(html).toContain('aria-label="Application link"');
    expect(html).toContain("Save link");
  });

  it("LinkedIn-only with a pending suggestion: shows the suggestion and the open form", () => {
    const html = text(render({ urls: ["https://www.linkedin.com/jobs/view/1"], apply_url_suggested: FOUND }));
    expect(html).toContain("Found by search, please check");
    expect(html).toContain(FOUND);
    expect(html).toMatch(/<details class="lm-change"[^>]*\sopen/);
  });

  it("no URL at all: says so and opens the form", () => {
    const html = text(render({ urls: [] }));
    expect(html).not.toContain("Apply opens:");
    expect(html).toContain("No application link is on file. Paste the company&#x27;s application link.");
    expect(html).toMatch(/<details class="lm-change"[^>]*\sopen/);
  });

  it("owner request 2026-11-27: the stored link is an anchor so it can be checked; a non-web value is not", () => {
    expect(render({ apply_url: FOUND, apply_url_source: "owner" })).toContain("<a ");
    expect(render({ apply_url: "javascript:alert(1)", apply_url_source: "owner", urls: [] })).not.toContain("<a ");
  });
});

describe("Application link: what the buttons send", () => {
  const pending = { apply_url_suggested: FOUND };

  it("Confirm sends the action and the job id only, never a URL", () => {
    const onConfirm = vi.fn();
    const tree = ApplicationLinkView({ job: { ...base, ...pending }, pending: false, open: false, onOpenChange: noop, onConfirm, form: null });
    const confirm = findAll(tree, (e) => e.type === "button" && e.props.children === "Confirm");
    expect(confirm).toHaveLength(1);
    (confirm[0].props.onClick as () => void)();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0]).toEqual([]);
  });

  it("Change opens the form", () => {
    const onOpenChange = vi.fn();
    const tree = ApplicationLinkView({ job: { ...base, ...pending }, pending: false, open: false, onOpenChange, onConfirm: noop, form: null });
    (findOne(tree, (e) => e.type === "button" && e.props.children === "Change").props.onClick as () => void)();
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it("disables Confirm while a request is pending", () => {
    const tree = ApplicationLinkView({ job: { ...base, ...pending }, pending: true, open: false, onOpenChange: noop, onConfirm: noop, form: null });
    expect(findOne(tree, (e) => e.type === "button" && e.props.children === "Confirm").props.disabled).toBe(true);
  });

  it("the details element follows the open prop", () => {
    expect(findOne(view({}, true), (e) => e.type === "details").props.open).toBe(true);
    expect(findOne(view({}, false), (e) => e.type === "details").props.open).toBe(false);
  });
});
