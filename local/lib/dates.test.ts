import { afterEach, describe, expect, it } from "vitest";
import { addDays, isoWeek, pageToday } from "./dates";

describe("dates", () => {
  it("adds days across month and year ends", () => {
    expect(addDays("2026-10-21", 7)).toBe("2026-10-28");
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("2028-02-25", 5)).toBe("2028-03-01");
  });
  it("labels the ISO week", () => {
    expect(isoWeek("2026-10-21")).toBe("2026-W43");
    expect(isoWeek("2027-01-01")).toBe("2026-W53");
  });
  it("honours JF_TODAY only when it is a plain date", () => {
    expect(pageToday({ JF_TODAY: "2030-01-02" })).toBe("2030-01-02");
    expect(pageToday({ JF_TODAY: "garbage" })).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(pageToday({})).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  describe("today is the machine-local calendar date, like jf's date.today()", () => {
    const original = process.env.TZ;
    afterEach(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    });
    const dayIn = (zone: string, instant: string) => {
      process.env.TZ = zone;
      return pageToday({}, new Date(instant));
    };

    it("is ahead of Eastern on a machine east of it", () => {
      // 23:30 on 21 Oct in New York is already 22 Oct in Tokyo
      expect(dayIn("Asia/Tokyo", "2026-10-22T03:30:00Z")).toBe("2026-10-22");
    });
    it("is behind Eastern on a machine west of it", () => {
      // 01:00 on 22 Oct in New York is still 21 Oct in Los Angeles
      expect(dayIn("America/Los_Angeles", "2026-10-22T05:00:00Z")).toBe("2026-10-21");
    });
    it("matches Eastern on an Eastern machine and pads month and day", () => {
      expect(dayIn("America/New_York", "2026-03-04T15:00:00Z")).toBe("2026-03-04");
    });
    it("lets JF_TODAY win over the clock", () => {
      process.env.TZ = "Asia/Tokyo";
      expect(pageToday({ JF_TODAY: "2030-01-02" }, new Date("2026-10-22T03:30:00Z"))).toBe("2030-01-02");
    });
  });
});
