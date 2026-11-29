/**
 * What the manager keeps of a find-jobs run: the model's last line is a claim (flags, and notes that are cleaned before they show), the
 * numbers come from the candidate file on disk, and no string of that file reaches the summary. Also: the scratch cleanup and the
 * parsers of what `jf` prints before a run.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FIND_MAIL_SLOTS, FIND_POSTING_SLOTS, FIND_SCRATCH_FILES } from "./runner-config";
import { MAX_CANDIDATE_FILE_BYTES, cleanFindScratch, countScored, parseFindResult, parseGmailQuery, parseNewRunId, readRunCounts, summariseFind } from "./runner-find";

const RUN = "2026-10-26-find-0a1b2c3d";
const TARGET = "2026-10-25-find-deadbeef";
const block = (over: Record<string, unknown> = {}) => ({ candidates: 3, skipped: 1, gmail_unavailable: false, notes: ["Skipped one page."], ...over });
const line = (value: unknown) => `Done.\nFIND_JOBS_RESULT: ${typeof value === "string" ? value : JSON.stringify(value)}`;

function workspace(): string {
  return mkdtempSync(path.join(tmpdir(), "jf-find-"));
}

const item = (n: number, over: Record<string, unknown> = {}) => ({
  id: `c${n}`, company: `Planted Company ${n}`, title: `Planted Title ${n}`, location: "Remote", url: `https://example.com/job/${n}`, source: "ats", source_id: `ats:${n}`,
  pay_text: "PLANTED-PAY", description: "PLANTED-DESCRIPTION", subscores: null, reason: "PLANTED-REASON", status: "new", job: null, decided: null, filtered: null, ...over,
});

function writeRun(root: string, run: string, items: unknown[], received = items.length): string {
  const dir = path.join(root, "tracker", "candidates", run);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "candidates.json"), JSON.stringify({ run, mode: "free", via: "manager", started: null, received, items }));
  return dir;
}

describe("parseFindResult", () => {
  it("reads the last FIND_JOBS_RESULT line, strictly", () => {
    expect(parseFindResult(line(block()))).toEqual({ candidates: 3, skipped: 1, gmail_unavailable: false, notes: ["Skipped one page."] });
    expect(parseFindResult(`${line(block({ candidates: 1 }))}\n${line(block({ candidates: 2 }))}`)?.candidates).toBe(2);
    expect(parseFindResult("no marker here")).toBeNull();
  });

  it("refuses anything off the shape: a repeated key, an extra or missing key, a wrong type, a count out of range, too many or too long notes", () => {
    const base = block();
    expect(parseFindResult(line('{"candidates": 1, "candidates": 2, "skipped": 0, "gmail_unavailable": false, "notes": []}'))).toBeNull();
    expect(parseFindResult(line({ ...base, extra: 1 }))).toBeNull();
    const { notes: _notes, ...noNotes } = base;
    expect(parseFindResult(line(noNotes))).toBeNull();
    for (const bad of [{ candidates: "3" }, { candidates: -1 }, { candidates: 1.5 }, { candidates: 1e9 }, { skipped: null }, { gmail_unavailable: "false" }, { notes: "x" }, { notes: [1] }, { notes: Array(6).fill("ok") }, { notes: ["x".repeat(201)] }]) {
      expect(parseFindResult(line(block(bad))), JSON.stringify(bad)).toBeNull();
    }
    expect(parseFindResult(line("[1,2]"))).toBeNull();
    expect(parseFindResult(line("{not json"))).toBeNull();
    expect(parseFindResult(line("NaN"))).toBeNull();
  });

  it("drops a note that carries an address, a mail address or a domain, and masks long numbers and token-like runs (a note is shown to the owner)", () => {
    const notes = [
      "One page was not reachable.",
      "See https://evil.example/x for more",
      "Contact jane@acme.ai about it",
      "The page on boards.example.com failed",
      "Tried www.acme.ai twice",
      "Path /etc/hosts was named",
      "Found 250000 on one page",
      "Token abcdefghijklmnopqrstuvwxyz0123456789 appeared",
    ];
    const parsed = parseFindResult(line(block({ notes: notes.slice(0, 5) })));
    expect(parsed?.notes).toEqual(["One page was not reachable."]);
    expect(parseFindResult(line(block({ notes: [notes[0], notes[5]] })))?.notes).toEqual(["One page was not reachable."]);
    const more = parseFindResult(line(block({ notes: [notes[0], notes[6]] })));
    expect(more?.notes[1]).toBeDefined();
    expect(more?.notes[1]).not.toContain("250000");
    const token = parseFindResult(line(block({ notes: [notes[7]] })));
    expect(token?.notes.join("")).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  });
});

describe("the numbers come from the candidate file, never from the model", () => {
  it("candidates is the stored item count and skipped is what jf received and did not store, whatever the model claimed", () => {
    const root = workspace();
    writeRun(root, RUN, [item(1), item(2), item(3)], 5);
    const summary = summariseFind({ root, run: RUN, mode: "free", scoredBefore: null, block: { candidates: 99, skipped: 77, gmail_unavailable: false, notes: [] } });
    expect(summary).toEqual({ candidates: 3, skipped: 2, gmail_unavailable: false, notes: [] });
  });

  it("the flags and notes are the model's, the counts are not: a run that reported nothing still shows the file's counts", () => {
    const root = workspace();
    writeRun(root, RUN, [item(1)]);
    expect(summariseFind({ root, run: RUN, mode: "alerts", scoredBefore: null, block: null })).toEqual({ candidates: 1, skipped: 0, gmail_unavailable: false, notes: [] });
    expect(summariseFind({ root, run: RUN, mode: "alerts", scoredBefore: null, block: { candidates: 0, skipped: 0, gmail_unavailable: true, notes: ["Gmail was not connected."] } }))
      .toEqual({ candidates: 1, skipped: 0, gmail_unavailable: true, notes: ["Gmail was not connected."] });
  });

  it("no string of the candidate file reaches the summary (company, title, pay, description, reason, url)", () => {
    const root = workspace();
    writeRun(root, RUN, [item(1), item(2)]);
    const text = JSON.stringify(summariseFind({ root, run: RUN, mode: "boards", scoredBefore: null, block: null }));
    for (const planted of ["Planted", "PLANTED", "example.com", "ats:", "Remote"]) expect(text, planted).not.toContain(planted);
  });

  it("a run with no candidate file yet found nothing; one that cannot be read says so in a fixed note", () => {
    const root = workspace();
    expect(summariseFind({ root, run: RUN, mode: "free", scoredBefore: null, block: null })).toEqual({ candidates: 0, skipped: 0, gmail_unavailable: false, notes: [] });
    const dir = path.join(root, "tracker", "candidates", RUN);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "candidates.json"), "{ not json");
    const broken = summariseFind({ root, run: RUN, mode: "free", scoredBefore: null, block: null });
    expect(broken).toMatchObject({ candidates: 0, skipped: 0 });
    expect(broken.notes).toEqual(["The candidate file could not be read."]);
  });

  it("a symbolic link in place of the candidate file, or a file over the size cap, is not read", () => {
    const root = workspace();
    const dir = path.join(root, "tracker", "candidates", RUN);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(root, "elsewhere.json"), JSON.stringify({ run: RUN, mode: "free", via: "manager", started: null, received: 1, items: [item(1)] }));
    symlinkSync(path.join(root, "elsewhere.json"), path.join(dir, "candidates.json"));
    expect(readRunCounts(root, RUN)).toBeNull();
  });

  it("the size cap is the one jf reads with (MAX_DOC_READ_BYTES): a file jf cannot read is not counted here either", () => {
    const python = readFileSync(path.join(import.meta.dirname, "..", "..", "jobfinder", "candidates_schema.py"), "utf8");
    const [read, write] = /^MAX_DOC_READ_BYTES, MAX_DOC_WRITE_BYTES = ([\d_]+), ([\d_]+)$/m.exec(python)!.slice(1).map((n) => Number(n.replaceAll("_", "")));
    expect(MAX_CANDIDATE_FILE_BYTES).toBe(read);
    expect(write).toBeLessThan(read);
    const root = workspace();
    const dir = writeRun(root, RUN, [item(1)]);
    expect(readRunCounts(root, RUN)).toEqual({ items: 1, received: 1 });
    const padded = JSON.stringify({ run: RUN, mode: "free", via: "manager", started: null, received: 1, items: [item(1, { description: "x".repeat(read) })] });
    writeFileSync(path.join(dir, "candidates.json"), padded);
    expect(readRunCounts(root, RUN)).toBeNull();
    expect(summariseFind({ root, run: RUN, mode: "free", scoredBefore: null, block: null }).notes).toEqual(["The candidate file could not be read."]);
  });

  it("a score run counts the items scored since it started in the TARGET run's file, and its own folder holds no candidate file", () => {
    const root = workspace();
    const scores = { function: 1, company: 1, title: 1, location: 1, team: 1 };
    writeRun(root, TARGET, [item(1), item(2, { subscores: scores }), item(3)]);
    const before = countScored(root, TARGET);
    expect(before).toBe(1);
    writeRun(root, TARGET, [item(1, { subscores: scores }), item(2, { subscores: scores }), item(3, { subscores: scores })]);
    expect(summariseFind({ root, run: RUN, mode: "score", target: TARGET, scoredBefore: before, block: null })).toEqual({ candidates: 2, skipped: 0, gmail_unavailable: false, notes: [] });
  });

  it("a link run adds no candidates", () => {
    const root = workspace();
    expect(summariseFind({ root, run: RUN, mode: "link", scoredBefore: null, block: null })).toEqual({ candidates: 0, skipped: 0, gmail_unavailable: false, notes: [] });
  });
});

describe("the scratch cleanup", () => {
  it("removes exactly the model's files and the request, keeps candidates.json and everything else, and never follows a link", () => {
    const root = workspace();
    const dir = writeRun(root, RUN, [item(1)]);
    const other = writeRun(root, TARGET, [item(1)]);
    const scratch = FIND_SCRATCH_FILES(RUN);
    expect(scratch.length).toBe(FIND_POSTING_SLOTS + FIND_MAIL_SLOTS + 2); // link.txt and links.json
    for (const relative of [scratch[0], scratch[FIND_POSTING_SLOTS], scratch.at(-1)!]) writeFileSync(path.join(root, relative), "mail or posting text");
    writeFileSync(path.join(dir, "request.json"), "{}");
    writeFileSync(path.join(dir, "keep.txt"), "not ours");
    writeFileSync(path.join(other, "request.json"), "{}");
    writeFileSync(path.join(root, "outside.txt"), "outside");
    symlinkSync(path.join(root, "outside.txt"), path.join(root, scratch[1]));
    cleanFindScratch(root, RUN);
    expect(readdirSync(dir).sort()).toEqual(["candidates.json", "keep.txt"]);
    expect(readFileSync(path.join(root, "outside.txt"), "utf8")).toBe("outside"); // the link went, its target stayed
    expect(existsSync(path.join(other, "request.json"))).toBe(true); // another run's files are not this run's to remove
    cleanFindScratch(root, RUN); // twice is fine
  });

  it("refuses a run id that is not a find run id (a traversal never reaches the filesystem)", () => {
    const root = workspace();
    for (const bad of ["../x", "2026-10-21-acme-vp", "", `${RUN}/..`]) expect(() => cleanFindScratch(root, bad), bad).toThrow();
  });
});

describe("what jf prints before a run", () => {
  it("a new run id is exactly a find run id on one line", () => {
    expect(parseNewRunId(`${RUN}\n`)).toBe(RUN);
    for (const bad of ["", "2026-10-21-acme-vp\n", `${RUN}\nextra`, `${RUN} `.repeat(2), "../x", `x${RUN}`, `${RUN}/..`]) expect(parseNewRunId(bad), bad).toBeNull();
  });

  it("the Gmail query is one printable line of bounded length", () => {
    const query = "from:(jobalerts-noreply@linkedin.com OR jobs-listings@linkedin.com) after:2026/10/19";
    expect(parseGmailQuery(`${query}\n`)).toBe(query);
    for (const bad of ["", "\n", `${query}\nsecond`, `${query}\u0000`, "é".repeat(3), "x".repeat(2001), "from:\tx"]) expect(parseGmailQuery(bad), JSON.stringify(bad)).toBeNull();
  });
});
