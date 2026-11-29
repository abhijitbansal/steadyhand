import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { humanOpensPerDay, linkStats, markOwnerNet, ownerNets, recentOpens, recordOpen, unmarkOwnerNet, IP_RETENTION_DAYS } from "./db";
import { freshDb } from "./testing/fake-d1";

const TOKEN = "a".repeat(22);
const HOME_V4 = "203.0.113.7";
const HOME_V6_A = "2001:db8:abcd:12:1111:2222:3333:4444";
const HOME_V6_B = "2001:db8:abcd:12:9999:8888:7777:6666";
const HOME_V6_NET = "2001:db8:abcd:12::/64";
const RECRUITER = "198.51.100.20";
const NOW = new Date("2026-11-15T12:00:00.000Z");
const MS_PER_DAY = 86_400_000;

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  ({ sqlite, db } = freshDb());
  sqlite.exec(`INSERT INTO links (token, alias, intro, revoked) VALUES ('${TOKEN}', 'labs', '', NULL)`);
});

const visit = (ip: string | null, event: "open" | "pdf" = "open", now = NOW) =>
  recordOpen(db, { token: TOKEN, ua: "ua", asn: 1, country: "US", cls: "human", event, ip }, now);

const rows = () =>
  sqlite.prepare("SELECT ip, net, owner FROM opens ORDER BY id").all() as { ip: string | null; net: string | null; owner: number }[];

describe("recordOpen with an IP", () => {
  it("stores the raw address and its network key", async () => {
    await visit(HOME_V6_A);
    expect(rows()).toEqual([{ ip: HOME_V6_A, net: HOME_V6_NET, owner: 0 }]);
  });

  it("stores no network key for a malformed address, so it can never match an owner network", async () => {
    await markOwnerNet(db, HOME_V4, "home", NOW);
    await visit("not-an-ip");
    expect(rows()).toEqual([{ ip: "not-an-ip", net: null, owner: 0 }]);
  });

  it("flags a visit from a marked network as the owner's when it is recorded", async () => {
    await markOwnerNet(db, HOME_V6_NET, "home", NOW);
    await visit(HOME_V6_B);
    expect(rows()[0].owner).toBe(1);
  });

  it("clears ip and net after the retention window but keeps the owner flag", async () => {
    await markOwnerNet(db, HOME_V4, "home", NOW);
    const old = new Date(NOW.getTime() - (IP_RETENTION_DAYS + 1) * MS_PER_DAY);
    await visit(HOME_V4, "open", old);
    await visit(RECRUITER, "open", old);
    await visit(RECRUITER);
    expect(rows()).toEqual([
      { ip: null, net: null, owner: 1 },
      { ip: null, net: null, owner: 0 },
      { ip: RECRUITER, net: RECRUITER, owner: 0 },
    ]);
  });
});

describe("markOwnerNet / unmarkOwnerNet", () => {
  it("backfills earlier visits from the network and lists it", async () => {
    await visit(HOME_V4);
    await visit(RECRUITER);
    await markOwnerNet(db, HOME_V4, "laptop at home", NOW);
    expect(rows().map((r) => r.owner)).toEqual([1, 0]);
    expect(await ownerNets(db)).toEqual([{ net: HOME_V4, label: "laptop at home", added: NOW.toISOString() }]);
  });

  it("unmarking clears the flag on visits that still carry the network", async () => {
    await markOwnerNet(db, HOME_V4, null, NOW);
    await visit(HOME_V4);
    await unmarkOwnerNet(db, HOME_V4);
    expect(rows()[0].owner).toBe(0);
    expect(await ownerNets(db)).toEqual([]);
  });

  it("refuses a value that is not a network key", async () => {
    await expect(markOwnerNet(db, "garbage", null, NOW)).rejects.toThrow(/network/);
  });
});

describe("counts leave the owner's visits out", () => {
  it("linkStats counts only non-owner opens and downloads", async () => {
    await markOwnerNet(db, HOME_V4, null, NOW);
    await visit(HOME_V4);
    await visit(HOME_V4, "pdf");
    await visit(RECRUITER);
    await visit(RECRUITER, "pdf");
    const row = (await linkStats(db)).find((r) => r.token === TOKEN)!;
    expect([row.human, row.pdf]).toEqual([1, 1]);
  });

  it("humanOpensPerDay leaves owner opens out", async () => {
    await markOwnerNet(db, HOME_V4, null, NOW);
    await visit(HOME_V4);
    await visit(RECRUITER);
    expect(await humanOpensPerDay(db, "2026-11-01")).toEqual([{ day: "2026-11-15", n: 1 }]);
  });
});

describe("recentOpens", () => {
  it("lists the newest visits first with alias, event, ip and owner flag, up to the limit", async () => {
    await markOwnerNet(db, HOME_V4, null, NOW);
    await visit(RECRUITER, "open", new Date(NOW.getTime() - 60_000));
    await visit(HOME_V4, "pdf");
    const list = await recentOpens(db, 1);
    expect(list).toEqual([
      { ts: NOW.toISOString(), alias: "labs", event: "pdf", class: "human", ip: HOME_V4, country: "US", owner: 1 },
    ]);
  });
});
