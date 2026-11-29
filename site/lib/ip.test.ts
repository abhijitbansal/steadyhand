import { describe, expect, it } from "vitest";
import { isNetworkKey, networkKey } from "./ip";

describe("networkKey", () => {
  it("keeps a whole IPv4 address as its own network", () => {
    expect(networkKey("203.0.113.7")).toBe("203.0.113.7");
  });

  it("reduces an IPv6 address to its /64 prefix, so rotating privacy addresses match", () => {
    expect(networkKey("2001:db8:abcd:12:1111:2222:3333:4444")).toBe("2001:db8:abcd:12::/64");
    expect(networkKey("2001:db8:abcd:12:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:abcd:12::/64");
  });

  it("expands a compressed IPv6 address before taking the prefix", () => {
    expect(networkKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
  });

  it("lower-cases IPv6 hex digits and drops leading zeros", () => {
    expect(networkKey("2001:0DB8:00AB:0001::9")).toBe("2001:db8:ab:1::/64");
  });

  it("treats an IPv4-mapped IPv6 address as IPv4", () => {
    expect(networkKey("::ffff:198.51.100.4")).toBe("198.51.100.4");
  });

  it("returns null for a missing or malformed address", () => {
    expect(networkKey(null)).toBeNull();
    expect(networkKey("")).toBeNull();
    expect(networkKey("not-an-ip")).toBeNull();
    expect(networkKey("300.1.1.1")).toBeNull();
    expect(networkKey("1:2:3")).toBeNull();
    expect(networkKey("1::2::3")).toBeNull();
  });
});

describe("isNetworkKey", () => {
  it("accepts the keys networkKey produces", () => {
    expect(isNetworkKey("203.0.113.7")).toBe(true);
    expect(isNetworkKey("2001:db8:abcd:12::/64")).toBe(true);
  });
  it("rejects raw IPv6 addresses, non-canonical prefixes and junk", () => {
    expect(isNetworkKey("2001:db8::1")).toBe(false);
    expect(isNetworkKey("2001:0db8:abcd:12::/64")).toBe(false);
    expect(isNetworkKey("garbage")).toBe(false);
    expect(isNetworkKey("")).toBe(false);
  });
});
