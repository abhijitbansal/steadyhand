import { describe, expect, it } from "vitest";
import { dueReminders } from "@local/lib/reminders";
import { ENUMS } from "@local/lib/stages-fixture";
import type { LocalData, LocalJob } from "@local/lib/types";

const TODAY = "2026-10-25";

const job = (id: string, over: Partial<LocalJob> = {}): LocalJob => ({
  id, company: "Acme", title: "VP", status: "applied", score: 80, score_band: "pursue", found: "2026-10-01", applied_on: "2026-10-05",
  next_action: "follow up", next_action_due: "2026-10-20", location: "Remote", remote: "remote-us", apply_method: "ats", apply_url: "https://x.example/apply", apply_url_source: null, apply_url_suggested: null, links_withheld: false, jd_empty: false, jd_fetchable: false,
  ats: "ashby", comp_posted: "$1 to $2", sources: [], urls: [], contacts: [], score_reasons: [], materials: [], record_missing: [], record_missing_no_cover: [],
  fields: [{ label: "Name", type: "text", value: "PLANTED-FIELD-VALUE", source: "bank", read_back: true, canonical_key: "full-name" }],
  messages: [{ file: "m.md", date: "2026-10-05", direction: "out", channel: "email", counterpart: "Sam", subject: "Hi", body: "PLANTED-MESSAGE-BODY" }],
  link_token: "PLANTED-LINK-TOKEN", history: [],
  timeline: {
    documents: { files: 0, draft_files: 0, resume_pdf: false, cover_text: false, newest_on: null, resume_version: null },
    form: { rows: 0, by_source: { bank: 0, user: 0, generated: 0, assumed: 0 }, read_back: 0, recorded_on: null },
    responses: { received: 0, sent: 0, last_received_on: null, last_sent_on: null },
  },
  ...over,
});

const data = (jobs: LocalJob[]): LocalData => ({
  generated_at: "2026-10-25T00:00:00+00:00", enums: { ...ENUMS, statuses: ["applied"], channels: ["email"], apply_methods: ["ats"] },
  site_url: null, owner: null, jobs, contacts: [], bank: [], search_scope: { criteria: [], companies: [], unreadable: false }, candidates: [], candidates_unreadable: 0, ignored: [], ignored_unreadable: false,
});

describe("dueReminders", () => {
  it("lists overdue and due-today reminders of open jobs, and nothing about a job beyond four fields", () => {
    const rows = dueReminders(
      data([
        job("a", { next_action_due: "2026-10-24" }),
        job("b", { company: "Globex", next_action: null, next_action_due: TODAY }),
        job("later", { next_action_due: "2026-10-26" }),
        job("none", { next_action_due: null }),
        job("closed", { status: "rejected", next_action_due: "2026-10-01" }),
        job("skipped", { status: "skip", next_action_due: "2026-10-01" }),
      ]),
      TODAY,
    );
    expect(rows).toEqual([
      { id: "a", company: "Acme", action: "follow up", due: "2026-10-24" },
      { id: "b", company: "Globex", action: null, due: TODAY },
    ]);
    const text = JSON.stringify(rows);
    for (const secret of ["PLANTED-FIELD-VALUE", "PLANTED-MESSAGE-BODY", "PLANTED-LINK-TOKEN", "$1 to $2", "x.example"]) expect(text).not.toContain(secret);
  });
});
