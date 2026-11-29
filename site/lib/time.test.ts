import { describe, expect, it } from "vitest";
import { DEFAULT_TZ, formatFull, formatRelative, formatStamp, todayIn } from "./time";

const NOW = Date.parse("2026-10-19T18:35:00.000Z");

describe("formatRelative", () => {
  it.each([
    ["2026-10-19T18:34:40.000Z", "just now"],
    ["2026-10-19T18:34:00.000Z", "1 min ago"],
    ["2026-10-19T18:15:00.000Z", "20 mins ago"],
    ["2026-10-19T17:35:00.000Z", "1 hr ago"],
    ["2026-10-19T15:35:00.000Z", "3 hrs ago"],
    ["2026-10-18T18:35:00.000Z", "1 day ago"],
    ["2026-10-12T18:35:00.000Z", "7 days ago"],
  ])("%s -> %s", (iso, want) => {
    expect(formatRelative(iso, NOW)).toBe(want);
  });

  it("returns null past 30 days so only the full date shows", () => {
    expect(formatRelative("2026-09-01T00:00:00.000Z", NOW)).toBeNull();
  });

  it("treats a future timestamp (clock skew) as just now", () => {
    expect(formatRelative("2026-10-19T18:40:00.000Z", NOW)).toBe("just now");
  });
});

describe("formatFull", () => {
  it("defaults to Eastern, daylight time in October", () => {
    expect(DEFAULT_TZ).toBe("America/New_York");
    expect(formatFull("2026-10-19T18:15:00.000Z")).toBe("Oct 19, 2026, 2:15 PM EDT");
  });

  it("shows standard time in winter", () => {
    expect(formatFull("2026-12-19T18:15:00.000Z")).toBe("Dec 19, 2026, 1:15 PM EST");
  });

  it("honours the viewer's zone", () => {
    expect(formatFull("2026-10-19T18:15:00.000Z", "Asia/Kolkata")).toBe("Oct 19, 2026, 11:45 PM GMT+5:30");
  });

  it("falls back to Eastern for an invalid zone", () => {
    expect(formatFull("2026-10-19T18:15:00.000Z", "Not/AZone")).toBe("Oct 19, 2026, 2:15 PM EDT");
  });
});

describe("formatStamp", () => {
  it("joins relative and full", () => {
    expect(formatStamp("2026-10-19T18:15:00.000Z", NOW)).toBe("20 mins ago · Oct 19, 2026, 2:15 PM EDT");
  });

  it("drops the relative part when too old", () => {
    expect(formatStamp("2026-09-01T16:00:00.000Z", NOW)).toBe("Sep 1, 2026, 12:00 PM EDT");
  });

  it("returns an en dash for null or unparseable input", () => {
    expect(formatStamp(null, NOW)).toBe("–");
    expect(formatStamp("garbage", NOW)).toBe("–");
  });
});

describe("todayIn", () => {
  it("late evening Eastern is still the same Eastern date while UTC has rolled over", () => {
    const instant = new Date("2026-10-22T02:30:00.000Z"); // 22:30 EDT on 21 Oct
    expect(instant.toISOString().slice(0, 10)).toBe("2026-10-22");
    expect(todayIn(DEFAULT_TZ, instant)).toBe("2026-10-21");
  });

  it("follows the standard-time offset after the clocks go back", () => {
    expect(todayIn(DEFAULT_TZ, new Date("2026-11-02T04:30:00.000Z"))).toBe("2026-11-01"); // 23:30 EST
  });

  it("falls back to Eastern for an invalid zone", () => {
    expect(todayIn("Not/AZone", new Date("2026-10-22T02:30:00.000Z"))).toBe("2026-10-21");
  });
});
