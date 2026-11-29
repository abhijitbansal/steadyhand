import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EMAIL_SCRATCH_FILES } from "./runner-config";
import {
  NEEDS_ATTENTION_WORDS, buildEmailQuery, cleanAllEmailScratch, cleanEmailScratch, counterFileName, createCounterFile, emailStatusFrom, hasDuplicateKeys, newRunNonce, parseEmailResult,
  parseEmailSeeds, removeCounterFiles, snapshotEmail, summariseEmail,
} from "./runner-email";

const JOB = "2026-10-21-acme-vp";

const block = (over: Record<string, unknown> = {}) => ({
  messages_filed: 2, drafts: [{ thread: "18f2a3b4c5d6e7f0" }], status_changes: [{ to: "screen", thread: "18f2a3b4c5d6e7f0" }], contacts_added: 1,
  gmail_unavailable: false, needs_attention: [], notes: ["Skipped two threads from other companies."], ...over,
});
const line = (value: unknown) => `Done.\nCHECK_EMAIL_RESULT: ${typeof value === "string" ? value : JSON.stringify(value)}`;

describe("parseEmailResult", () => {
  it("reads the one result line", () => {
    expect(parseEmailResult(line(block()))).toEqual({ ...block(), over_cap: false });
  });

  it("takes the last result line when there are several", () => {
    const text = `${line(block({ messages_filed: 9 }))}\n${line(block({ messages_filed: 1 }))}`;
    expect(parseEmailResult(text)?.messages_filed).toBe(1);
  });

  it.each([
    ["no line", "Done. Nothing else."],
    ["empty text", ""],
    ["not JSON", line("{messages_filed: 1}")],
    ["JSON that is not an object", line("[1,2]")],
    ["null", line("null")],
    ["the marker mid-line", `see CHECK_EMAIL_RESULT: ${JSON.stringify(block())}`],
    ["indented marker", `  CHECK_EMAIL_RESULT: ${JSON.stringify(block())}`],
    ["a missing key", line((() => { const b = block(); delete (b as Record<string, unknown>).notes; return b; })())],
    ["an extra key", line(block({ send: true }))],
    ["messages_filed as text", line(block({ messages_filed: "2" }))],
    ["messages_filed negative", line(block({ messages_filed: -1 }))],
    ["messages_filed fractional", line(block({ messages_filed: 1.5 }))],
    ["messages_filed above any sane number", line(block({ messages_filed: 101 }))],
    ["contacts_added above any sane number", line(block({ contacts_added: 101 }))],
    ["a repeated key (the hook refuses it too)", `Done.\nCHECK_EMAIL_RESULT: ${JSON.stringify(block()).replace('"messages_filed":2,', '"messages_filed":2,"messages_filed":0,')}`],
    ["a repeated key with the other value last", `Done.\nCHECK_EMAIL_RESULT: ${JSON.stringify(block()).replace('"contacts_added":1', '"contacts_added":9,"contacts_added":1')}`],
    ["a repeated key inside a draft", `Done.\nCHECK_EMAIL_RESULT: ${JSON.stringify(block()).replace('{"thread":"18f2a3b4c5d6e7f0"}]', '{"thread":"abc1","thread":"18f2a3b4c5d6e7f0"}]')}`],
    ["gmail_unavailable as text", line(block({ gmail_unavailable: "false" }))],
    ["gmail_unavailable as number", line(block({ gmail_unavailable: 0 }))],
    ["drafts not a list", line(block({ drafts: 2 }))],
    ["a hundred and one drafts", line(block({ drafts: Array.from({ length: 101 }, () => ({ thread: "abc1" })) }))],
    ["a draft without a thread", line(block({ drafts: [{}] }))],
    ["a draft with an extra key", line(block({ drafts: [{ thread: "abc1", to: "x@y.example" }] }))],
    ["a thread that is not an id", line(block({ drafts: [{ thread: "a b" }] }))],
    ["a thread with a path", line(block({ drafts: [{ thread: "../x" }] }))],
    ["a status change to nothing", line(block({ status_changes: [{ thread: "abc1" }] }))],
    ["a status change to a made-up status", line(block({ status_changes: [{ to: "hired", thread: "abc1" }] }))],
    ["a status change to offer (a run never sets it)", line(block({ status_changes: [{ to: "offer", thread: "abc1" }] }))],
    ["a status change to rejected (a run never sets it)", line(block({ status_changes: [{ to: "rejected", thread: "abc1" }] }))],
    ["a hundred and one status changes", line(block({ status_changes: Array.from({ length: 101 }, () => ({ to: "screen", thread: "abc1" })) }))],
    ["needs_attention with free text", line(block({ needs_attention: ["call them"] }))],
    ["needs_attention duplicates", line(block({ needs_attention: ["accepted", "accepted"] }))],
    ["notes not strings", line(block({ notes: [1] }))],
    ["more than five notes", line(block({ notes: ["a", "b", "c", "d", "e", "f"] }))],
    ["a note over 200 characters", line(block({ notes: ["x".repeat(201)] }))],
  ])("is invalid for %s", (_name, text) => {
    expect(parseEmailResult(text)).toBeNull();
  });

  it("accepts the empty result, a Gmail-unavailable result and every needs_attention word", () => {
    const empty = block({ messages_filed: 0, drafts: [], status_changes: [], contacts_added: 0, notes: [] });
    expect(parseEmailResult(line(empty))).toEqual({ ...empty, over_cap: false });
    expect(parseEmailResult(line(block({ gmail_unavailable: true })))).toMatchObject({ gmail_unavailable: true });
    const words = ["offer", "rejected", "accepted", "declined", "withdrawn", "ghosted", "applied", "other"];
    expect([...NEEDS_ATTENTION_WORDS]).toEqual(words);
    expect(parseEmailResult(line(block({ needs_attention: words })))?.needs_attention).toEqual(words);
  });

  it("accepts a report at every limit of a run and marks none of them over the cap", () => {
    const atLimit = block({
      messages_filed: 10, contacts_added: 3, drafts: Array.from({ length: 3 }, (_, i) => ({ thread: `abc${i}` })), status_changes: [{ to: "interview", thread: "abc1" }],
    });
    expect(parseEmailResult(line(atLimit))?.over_cap).toBe(false);
  });

  it.each([
    ["eleven messages", { messages_filed: 11 }],
    ["four contacts", { contacts_added: 4 }],
    ["four drafts", { drafts: Array.from({ length: 4 }, (_, i) => ({ thread: `abc${i}` })) }],
    ["two status changes", { status_changes: [{ to: "screen", thread: "abc1" }, { to: "interview", thread: "abc2" }] }],
  ])("a well-formed report of %s is read, not rejected, and marked over the cap", (_name, over) => {
    const parsed = parseEmailResult(line(block(over)));
    expect(parsed).not.toBeNull();
    expect(parsed?.over_cap).toBe(true);
  });
});

describe("hasDuplicateKeys", () => {
  it.each([
    ['{"a":1,"a":2}', true], ['{"a":1,"b":{"x":1,"x":2}}', true], ['{"a":[{"k":1,"k":2}]}', true], ['{"a":1,"b":2,"a":3}', true], ['{"a\\u0062":1,"ab":2}', true],
    ['{"a":1,"b":2}', false], ['{"a":{"x":1},"b":{"x":2}}', false], ['{"a":["a","a"]}', false], ['{"a":"a","b":"a"}', false], ['{"a":"x\\"y","b":"x\\"y"}', false], ["[]", false], ['{"a":{"a":1}}', false],
  ])("%s -> %s", (text, expected) => {
    expect(hasDuplicateKeys(text)).toBe(expected);
  });
});

function workspace() {
  const root = mkdtempSync(path.join(tmpdir(), "jf-email-"));
  const jobDir = path.join(root, "tracker", "jobs", JOB);
  mkdirSync(path.join(jobDir, "messages"), { recursive: true });
  mkdirSync(path.join(root, "tracker", "contacts"), { recursive: true });
  const setStatus = (status: string) => writeFileSync(path.join(jobDir, "job.md"), `---\nid: ${JOB}\ncompany: Acme\nstatus: ${status}\nscore: 80\n---\n## Notes\nstatus: fake\n`);
  setStatus("applied");
  return { root, jobDir, setStatus };
}

describe("emailStatusFrom", () => {
  it("reads the status from the front matter only", () => {
    const w = workspace();
    expect(emailStatusFrom(w.root, JOB)).toBe("applied");
  });

  it("is null for a missing job file, a file without front matter or a status that is not a word", () => {
    const w = workspace();
    expect(emailStatusFrom(w.root, "2026-10-21-nobody")).toBeNull();
    writeFileSync(path.join(w.jobDir, "job.md"), "status: applied\n");
    expect(emailStatusFrom(w.root, JOB)).toBeNull();
    writeFileSync(path.join(w.jobDir, "job.md"), "---\nstatus: applied; rm\n---\n");
    expect(emailStatusFrom(w.root, JOB)).toBeNull();
  });
});

describe("cleanEmailScratch", () => {
  it("removes the numbered inbox and draft files and nothing else in the folder", () => {
    const w = workspace();
    for (const name of EMAIL_SCRATCH_FILES) writeFileSync(path.join(w.jobDir, name), "x");
    writeFileSync(path.join(w.jobDir, "messages", "2026-10-14-in-email-hello.md"), "kept");
    writeFileSync(path.join(w.jobDir, "messages", "inbox-11.txt"), "kept");
    writeFileSync(path.join(w.jobDir, "messages", "notes.txt"), "kept");
    cleanEmailScratch(w.root, JOB);
    for (const name of EMAIL_SCRATCH_FILES) expect(existsSync(path.join(w.jobDir, name)), name).toBe(false);
    for (const name of ["2026-10-14-in-email-hello.md", "inbox-11.txt", "notes.txt"]) expect(existsSync(path.join(w.jobDir, "messages", name)), name).toBe(true);
  });

  it("removes a symbolic link under a scratch name without touching its target", () => {
    const w = workspace();
    const target = path.join(w.root, "precious.txt");
    writeFileSync(target, "keep me");
    symlinkSync(target, path.join(w.jobDir, "messages", "inbox-1.txt"));
    cleanEmailScratch(w.root, JOB);
    expect(existsSync(path.join(w.jobDir, "messages", "inbox-1.txt"))).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("keep me");
  });

  it("is quiet when there is no messages folder or no job folder", () => {
    const w = workspace();
    expect(() => cleanEmailScratch(w.root, "2026-10-21-nobody")).not.toThrow();
    expect(() => cleanEmailScratch(path.join(w.root, "nowhere"), JOB)).not.toThrow();
  });
});

describe("summariseEmail", () => {
  const file = (w: ReturnType<typeof workspace>, name: string) => writeFileSync(path.join(w.jobDir, "messages", name), "---\n---\n");
  const parsed = () => parseEmailResult(line(block()));

  it("counts what the tracker holds, not what the block says", () => {
    const w = workspace();
    file(w, "2026-10-01-in-email-old.md");
    const before = snapshotEmail(w.root, JOB);
    file(w, "2026-10-14-in-email-new-one.md");
    writeFileSync(path.join(w.root, "tracker", "contacts", "jane-doe.md"), "---\n---\n");
    w.setStatus("screen");
    const summary = summariseEmail(w.root, JOB, before, parsed(), "invalid", 1);
    expect(summary.messages_filed).toBe(1); // the block said 2
    expect(summary.contacts_added).toBe(1);
    expect(summary.status_change).toEqual({ from: "applied", to: "screen", thread: "18f2a3b4c5d6e7f0" });
    expect(summary.drafts).toBe(1);
    expect(summary.block).toBe("ok");
  });

  it("reports no status change when the file did not change, whatever the block says", () => {
    const w = workspace();
    const before = snapshotEmail(w.root, JOB);
    expect(summariseEmail(w.root, JOB, before, parsed(), "invalid", 0).status_change).toBeNull();
  });

  it("reports a status the block did not mention with no thread, and ignores a block entry that did not happen", () => {
    const w = workspace();
    const before = snapshotEmail(w.root, JOB);
    w.setStatus("rejected");
    const summary = summariseEmail(w.root, JOB, before, parsed(), "invalid", 0);
    expect(summary.status_change).toEqual({ from: "applied", to: "rejected", thread: null });
  });

  it("without a usable block it still reports the verified counts and marks the block", () => {
    const w = workspace();
    const before = snapshotEmail(w.root, JOB);
    file(w, "2026-10-14-in-email-new.md");
    expect(summariseEmail(w.root, JOB, before, null, "missing", 0)).toMatchObject({ messages_filed: 1, drafts: 0, gmail_unavailable: false, needs_attention: [], notes: 0, block: "missing" });
    expect(summariseEmail(w.root, JOB, before, null, "invalid", 0).block).toBe("invalid");
  });

  it("takes only the flags and words of a valid block, and the number of notes, never their text", () => {
    const w = workspace();
    const before = snapshotEmail(w.root, JOB);
    const summary = summariseEmail(w.root, JOB, before, parseEmailResult(line(block({ gmail_unavailable: true, needs_attention: ["accepted"], notes: ["a", "b"] }))), "invalid", 0);
    expect(summary).toMatchObject({ gmail_unavailable: true, needs_attention: ["accepted"], notes: 2 });
    expect(JSON.stringify(summary)).not.toContain("Skipped");
  });

  it("shows the draft count it is given (the hook's counter), never the model's claim, and null stays null", () => {
    const w = workspace();
    const before = snapshotEmail(w.root, JOB);
    const claimsThree = parseEmailResult(line(block({ drafts: Array.from({ length: 3 }, (_, i) => ({ thread: `abc${i}` })) })));
    expect(summariseEmail(w.root, JOB, before, claimsThree, "invalid", 0).drafts).toBe(0);
    expect(summariseEmail(w.root, JOB, before, parseEmailResult(line(block({ drafts: [] }))), "invalid", 2).drafts).toBe(2);
    expect(summariseEmail(w.root, JOB, before, claimsThree, "invalid", null).drafts).toBeNull();
    expect(summariseEmail(w.root, JOB, before, null, "missing", 1).drafts).toBe(1);
  });

  const contact = (w: ReturnType<typeof workspace>, name: string, text: string) => writeFileSync(path.join(w.root, "tracker", "contacts", name), text);

  it("finds a contact the run CHANGED by its content, not only new files", () => {
    const w = workspace();
    contact(w, "jane-doe.md", "---\nkind: recruiter\ncompany: Acme\nemail: jane@acme.ai\n---\n## Notes\n");
    contact(w, "john-roe.md", "---\nkind: recruiter\n---\n");
    const before = snapshotEmail(w.root, JOB);
    contact(w, "jane-doe.md", "---\nkind: hiring-manager\ncompany: Vandelay Latex\nemail: jane@vandelay.com\n---\n## Notes\n");
    contact(w, "new-person.md", "---\nkind: recruiter\n---\n");
    const summary = summariseEmail(w.root, JOB, before, parsed(), "invalid", 0);
    expect(summary.contacts_added).toBe(1);
    expect(summary.contacts_changed).toBe(1);
    expect(summary.needs_review).toBe(true);
  });

  it("an untouched contact is neither added nor changed, and a rewrite with the same bytes is not a change", () => {
    const w = workspace();
    contact(w, "jane-doe.md", "---\nkind: recruiter\n---\n");
    const before = snapshotEmail(w.root, JOB);
    contact(w, "jane-doe.md", "---\nkind: recruiter\n---\n");
    expect(summariseEmail(w.root, JOB, before, parsed(), "invalid", 0)).toMatchObject({ contacts_added: 0, contacts_changed: 0, needs_review: false });
  });

  it("a deleted contact is not counted as changed", () => {
    const w = workspace();
    contact(w, "jane-doe.md", "x");
    const before = snapshotEmail(w.root, JOB);
    writeFileSync(path.join(w.root, "tracker", "contacts", "jane-doe.md"), "x");
    expect(summariseEmail(w.root, JOB, before, parsed(), "invalid", 0).contacts_changed).toBe(0);
  });

  it("reads job.md, messages and contacts but the summary carries only a status word, counts, flags and hashes' verdicts, never their text", () => {
    const SECRETS = ["Dear Jordan, the offer is 412000", "jane@acme.ai", "Jane Secret-Name", "private recruiter note", "vandelay.com"];
    const w = workspace();
    writeFileSync(path.join(w.jobDir, "job.md"), `---\nstatus: applied\ncompany: Acme\nnote: ${SECRETS[3]}\n---\nBody mentions ${SECRETS[4]}\n`);
    writeFileSync(path.join(w.jobDir, "messages", "2026-10-01-in-email-old.md"), `---\n---\n${SECRETS[0]}\n`);
    contact(w, "jane-doe.md", `---\nname: ${SECRETS[2]}\nemail: ${SECRETS[1]}\n---\n`);
    const before = snapshotEmail(w.root, JOB);
    // The snapshot keeps a status word, file names and a hash per contact: no file text.
    expect(before.status).toBe("applied");
    for (const hash of before.contacts.values()) expect(hash).toMatch(/^[0-9a-f]{64}$/);
    for (const secret of SECRETS) expect(JSON.stringify([before.status, [...before.messages], [...before.contacts]])).not.toContain(secret);
    writeFileSync(path.join(w.jobDir, "messages", "2026-10-14-in-email-new.md"), `---\n---\n${SECRETS[0]}\n`);
    contact(w, "jane-doe.md", `---\nname: ${SECRETS[2]}\nemail: changed-${SECRETS[1]}\n---\n`);
    contact(w, "new-person.md", `---\nname: Someone Else\n---\n`);
    w.setStatus("screen");
    const summary = summariseEmail(w.root, JOB, before, parsed(), "invalid", 1);
    const text = JSON.stringify(summary);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(Object.keys(summary).sort()).toEqual(["block", "contacts_added", "contacts_changed", "drafts", "gmail_unavailable", "messages_filed", "needs_attention", "needs_review", "notes", "status_change"]);
    expect(summary).toMatchObject({ messages_filed: 1, contacts_added: 1, contacts_changed: 1, needs_review: true, status_change: { from: "applied", to: "screen" } });
    for (const [key, value] of Object.entries(summary)) {
      if (key === "status_change" || key === "needs_attention") continue;
      expect(["number", "boolean", "string"].includes(typeof value) || value === null, key).toBe(true);
    }
    expect(summary.status_change?.from).toMatch(/^[a-z]+$/);
    expect(summary.status_change?.to).toMatch(/^[a-z]+$/);
  });

  it("a report above the run's limits keeps the tracker's facts and marks the block over-cap, not invalid", () => {
    const w = workspace();
    const before = snapshotEmail(w.root, JOB);
    file(w, "2026-10-14-in-email-new.md");
    const over = parseEmailResult(line(block({ drafts: Array.from({ length: 4 }, (_, i) => ({ thread: `abc${i}` })) })));
    expect(summariseEmail(w.root, JOB, before, over, "invalid", 3)).toMatchObject({ block: "over-cap", messages_filed: 1, drafts: 3 });
  });
});

describe("cleanAllEmailScratch", () => {
  const OTHER = "2026-10-22-globex-cto";

  it("removes leftover inbox and draft files of every job and nothing else", () => {
    const w = workspace();
    mkdirSync(path.join(w.root, "tracker", "jobs", OTHER, "messages"), { recursive: true });
    for (const job of [JOB, OTHER]) {
      const folder = path.join(w.root, "tracker", "jobs", job, "messages");
      for (const name of ["inbox-1.txt", "inbox-10.txt", "draft-2.txt", "inbox-99.txt", "draft-x.txt"]) writeFileSync(path.join(folder, name), "an email body");
      writeFileSync(path.join(folder, "2026-10-14-in-email-hello.md"), "kept");
      writeFileSync(path.join(folder, "notes.txt"), "kept");
      writeFileSync(path.join(folder, "my-draft-1.txt"), "kept");
    }
    expect(cleanAllEmailScratch(w.root)).toBe(10);
    for (const job of [JOB, OTHER]) {
      expect(readdirSync(path.join(w.root, "tracker", "jobs", job, "messages")).sort()).toEqual(["2026-10-14-in-email-hello.md", "my-draft-1.txt", "notes.txt"]);
    }
  });

  it("removes a symbolic link without following it, and is quiet when there is no tracker", () => {
    const w = workspace();
    const target = path.join(w.root, "precious.txt");
    writeFileSync(target, "keep me");
    symlinkSync(target, path.join(w.jobDir, "messages", "draft-3.txt"));
    expect(cleanAllEmailScratch(w.root)).toBe(1);
    expect(readFileSync(target, "utf8")).toBe("keep me");
    expect(() => cleanAllEmailScratch(path.join(w.root, "nowhere"))).not.toThrow();
  });
});

describe("the seeds the manager reads before a run", () => {
  const seeds = (over: Record<string, unknown> = {}) => {
    const base = { company: "Acme AI", domains: ["acme.ai"], addresses: ["indie@gmail.com"], relays: ["no-reply@us.greenhouse-mail.io"] };
    const merged = { ...base, ...over };
    return JSON.stringify({ ...merged, query: buildEmailQuery(merged.domains as string[], merged.addresses as string[], merged.relays as string[]), ...("query" in over ? { query: over.query } : {}) });
  };

  it("reads what jf email-seeds --json prints, and rebuilds the query it prints", () => {
    expect(parseEmailSeeds(seeds())).toEqual({
      company: "Acme AI", domains: ["acme.ai"], addresses: ["indie@gmail.com"], relays: ["no-reply@us.greenhouse-mail.io"],
      query: "(from:acme.ai OR to:acme.ai OR from:indie@gmail.com OR to:indie@gmail.com OR from:no-reply@us.greenhouse-mail.io)",
    });
  });

  it.each([
    ["not JSON", "company: Acme"], ["an array", "[]"], ["a different query", seeds({ query: "(from:evil.example)" })], ["an operator in the query", seeds({ query: "(from:acme.ai) OR in:anywhere" })],
    ["an empty query", seeds({ domains: [], addresses: [], relays: [] })], ["an upper-case domain", seeds({ domains: ["ACME.ai"] })], ["a domain with a space", seeds({ domains: ["a b.example"] })],
    ["a repeated domain", seeds({ domains: ["acme.ai", "acme.ai"] })], ["nine domains", seeds({ domains: Array.from({ length: 9 }, (_, i) => `d${i}.example`) })],
    ["a percent address", seeds({ addresses: ["x%y.example@gmail.com"] })], ["a company with a line break", seeds({ company: "Acme\nAI" })],
    ["an extra key", JSON.stringify({ ...JSON.parse(seeds()), send: true })], ["a missing key", JSON.stringify({ company: "x", domains: ["a.example"], query: "(from:a.example OR to:a.example)" })],
  ])("refuses %s", (_name, text) => {
    expect(parseEmailSeeds(text)).toBeNull();
  });

  it("builds the query the same way jobfinder/email_seeds.py does (drift test against the hook's copy)", () => {
    expect(buildEmailQuery(["a.example"], [], [])).toBe("(from:a.example OR to:a.example)");
    expect(buildEmailQuery([], [], [])).toBe("");
    expect(buildEmailQuery([], ["x@gmail.com"], ["n@us.greenhouse-mail.io"])).toBe("(from:x@gmail.com OR to:x@gmail.com OR from:n@us.greenhouse-mail.io)");
  });
});

describe("the counter file", () => {
  const dir = () => mkdtempSync(path.join(tmpdir(), "jf-counters-"));

  it("is created 0600 with zero counts and the run's nonce, exclusively", () => {
    const runs = dir();
    const nonce = newRunNonce();
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    const file = createCounterFile(runs, nonce);
    expect(path.basename(file)).toBe(counterFileName(nonce));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ nonce, create_draft: 0, add_contact: 0, set_status: 0, guard: 0, draft_guard: 0 });
    expect(() => createCounterFile(runs, nonce)).toThrow();
  });

  it("two runs get different nonces, and stale counter files (and only those) are removed", () => {
    const runs = dir();
    expect(newRunNonce()).not.toBe(newRunNonce());
    const file = createCounterFile(runs, newRunNonce());
    writeFileSync(path.join(runs, "active.pid"), "{}");
    writeFileSync(path.join(runs, "counters-notanonce.json"), "{}");
    removeCounterFiles(runs);
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(runs).sort()).toEqual(["active.pid", "counters-notanonce.json"]);
    expect(lstatSync(path.join(runs, "active.pid")).isFile()).toBe(true);
  });
});
