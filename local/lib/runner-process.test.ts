import { describe, expect, it, vi } from "vitest";
import { makeStartCache } from "./runner-process";

describe("makeStartCache (a server's own start time, for its pid file)", () => {
  it("never remembers a failed lookup: it asks again until ps answers, then keeps the answer", () => {
    const lookup = vi.fn<(pid: number) => string | null>().mockReturnValueOnce(null).mockReturnValueOnce("Fri Nov 27 02:49:40 2026").mockReturnValue("Sat Nov 28 00:00:00 2026");
    const start = makeStartCache(4242, lookup);
    expect(start()).toBeNull(); // the first lookup failed: every later pid file must not carry null for the server's lifetime
    expect(start()).toBe("Fri Nov 27 02:49:40 2026");
    expect(start()).toBe("Fri Nov 27 02:49:40 2026");
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledWith(4242);
  });
});
