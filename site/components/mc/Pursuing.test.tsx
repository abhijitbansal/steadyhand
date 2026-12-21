import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { toCard } from "@/lib/applied";
import type { SharedJob } from "@/lib/types";
import { Pursuing, pursuingReason, type PursuingProps } from "./Pursuing";

const TODAY = "2026-10-21";

const job = (id: string, over: Partial<SharedJob> = {}): SharedJob => ({
  id, company: `Company ${id}`, title: "Director", status: "pursue", score: 70, score_band: null, found: "2026-10-01",
  applied_on: null, next_action: null, next_action_due: null, ...over,
});

const cards = [
  toCard(job("t1", { status: "tailored" }), TODAY),
  toCard(job("p1"), TODAY),
  toCard(job("p2"), TODAY),
];

const render = (over: Partial<PursuingProps> = {}) => renderToStaticMarkup(<Pursuing cards={cards} {...over} />);

describe("pursuingReason", () => {
  it("says Needs documents for pursue, Docs ready for tailored, Drafting documents when a run is active", () => {
    const [t1, p1] = cards;
    expect(pursuingReason(p1)).toBe("Needs documents");
    expect(pursuingReason(t1)).toBe("Docs ready, apply next");
    expect(pursuingReason(p1, { drafting: new Set(["p1"]) })).toBe("Drafting documents");
    expect(pursuingReason(p1, { drafting: new Set(["other"]) })).toBe("Needs documents");
  });

  it("says Draft ready for a pursue job whose draft is complete, unless it is being drafted again; a tailored job stays Docs ready", () => {
    const [t1, p1] = cards;
    expect(pursuingReason(p1, { drafted: new Set(["p1"]) })).toBe("Draft ready, review and approve");
    expect(pursuingReason(p1, { drafted: new Set(["p1"]), drafting: new Set(["p1"]) })).toBe("Drafting documents");
    expect(pursuingReason(t1, { drafted: new Set(["t1"]) })).toBe("Docs ready, apply next");
  });
});

describe("the server and client split", () => {
  // MissionControlView is a server component whose callers pass functions (job links, "how found"). A function cannot cross into a client
  // component, so Pursuing stays a server component and hands the client filter drawn cards only (the JobRows / rowItems pattern).
  const read = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8");

  it("Pursuing is not a client component, and only the filter is; the filter takes data props only", () => {
    expect(read("Pursuing.tsx")).not.toMatch(/^\s*["']use client["']/);
    expect(read("PursuingFilter.tsx")).toMatch(/^\s*["']use client["']/);
    expect(read("Pursuing.tsx")).toMatch(/<PursuingFilter items=\{items\} showDrafts=\{[^}]*\} \/>/);
  });
});

describe("Pursuing", () => {
  it("renders every card before hydration, with the chips All (3), Needs documents (2), Docs ready (1) and All pressed", () => {
    const html = render();
    for (const id of ["t1", "p1", "p2"]) expect(html).toContain(`Company ${id}`);
    expect(html).toContain('data-testid="pursuing"');
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>All <span class="count">3<\/span><\/button>/);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>Needs documents <span class="count">2<\/span><\/button>/);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>Docs ready <span class="count">1<\/span><\/button>/);
  });

  it("each card says what it needs", () => {
    const html = render();
    expect((html.match(/>Needs documents</g) ?? []).length).toBe(2); // the two pursue cards (the chip button carries a count after its words)
    expect(html).toContain(">Docs ready, apply next<");
  });

  it("with the drafts known there is a Draft ready chip; without them (the hosted page) there is none, because it could only say zero", () => {
    const html = render({ documents: { drafted: new Set(["p1"]) } });
    expect(html).toMatch(/>Needs documents <span class="count">1<\/span>/);
    expect(html).toMatch(/>Draft ready <span class="count">1<\/span>/);
    expect(html).toMatch(/>Docs ready <span class="count">1<\/span>/);
    expect(render()).not.toContain("Draft ready");
    expect(render({ documents: { drafting: new Set(["p1"]) } })).not.toContain("Draft ready");
  });

  it("an empty list shows the empty line and zero counts without throwing", () => {
    const html = render({ cards: [] });
    expect(html).toContain("Nothing is being pursued yet.");
    expect(html).toContain('<span class="count">0</span></button>');
    expect(html).not.toContain("job-card");
  });

  it("a card in drafting shows Drafting documents; without the prop it does not", () => {
    expect(render({ documents: { drafting: new Set(["p1"]) } })).toContain(">Drafting documents<");
    expect(render()).not.toContain("Drafting documents");
  });

  it("an overdue reminder keeps winning the chip, and the card says it is also in Needs action now", () => {
    const late = toCard(job("late", { next_action_due: "2026-10-15" }), TODAY);
    const html = render({ cards: [late], documents: { drafting: new Set(["late"]) } });
    expect(html).toContain(">overdue 6d<");
    expect(html).not.toContain(">Drafting documents<");
    expect(html).toContain("Also listed in Needs action now");
  });

  it("links a card to its job page and its case-study page only when given, one anchor each", () => {
    const LINK = "/c/FakeCardToken_aaaaaaaaaa?preview=1";
    const html = render({ cards: [cards[0]], jobHref: (id) => `/jobs/${id}`, links: { t1: LINK }, via: () => "Referral" });
    expect(html).toContain('<a class="stretch" href="/jobs/t1">');
    expect(html).toContain(`href="${LINK}"`);
    expect(html).toContain(">Referral<");
    const bare = render({ cards: [cards[0]] });
    expect(bare).not.toContain("<a ");
  });
});
