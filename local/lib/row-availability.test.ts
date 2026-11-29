import { describe, expect, it, vi } from "vitest";
import { emailAvailabilityByJob, PROBE_FAILED } from "./row-availability";
import type { Availability } from "./runner";

const IDS = ["2026-10-01-a-vp", "2026-10-02-b-cto", "2026-10-03-c-head"];
const HAND = "Or run it by hand in a Claude Code session in this repository: /jf-check-email-job <job>";

describe("emailAvailabilityByJob", () => {
  it("asks the runner once however many rows there are, and names each row's own job in the by-hand hint", async () => {
    const probe = vi.fn(async (): Promise<Availability> => ({ available: false, reason: "Claude Code (`claude`) was not found on this machine.", hint: HAND }));
    const got = await emailAvailabilityByJob(IDS, probe);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(undefined);
    expect([...got.keys()]).toEqual(IDS);
    expect(got.get(IDS[1])?.hint).toBe(HAND.replace("<job>", IDS[1]));
    expect(got.get(IDS[1])?.reason).toContain("was not found");
  });

  it("passes an available answer through to every row unchanged", async () => {
    const got = await emailAvailabilityByJob(IDS, async () => ({ available: true, reason: null, hint: null }));
    expect([...got.values()].every((a) => a.available && a.reason === null && a.hint === null)).toBe(true);
  });

  it("asks nothing when no row needs action", async () => {
    const probe = vi.fn();
    expect((await emailAvailabilityByJob([], probe)).size).toBe(0);
    expect(probe).not.toHaveBeenCalled();
  });

  it("never throws: a probe that fails leaves every row unavailable with a plain reason", async () => {
    const got = await emailAvailabilityByJob(IDS, async () => { throw new Error("spawn EACCES /Users/someone/secret"); });
    expect(got.size).toBe(3);
    for (const a of got.values()) expect(a).toEqual({ available: false, reason: PROBE_FAILED, hint: null });
    expect(JSON.stringify([...got])).not.toContain("secret"); // the error's own text never reaches the page
  });
});
