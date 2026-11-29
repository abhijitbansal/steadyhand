import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetEnumsCache } from "./actions";
import { resetDataCache } from "./data";
import { handleExtBank } from "./ext-bank";
import { EXTENSION_ID } from "./extension-id";
import { setJfRunner, type JfResult } from "./jf";
import { PAIR_TOKEN, PORT, UI_TOKEN, testConfig } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;
const EXT_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
const ok = (stdout = ""): JfResult => ({ code: 0, stdout, stderr: "" });
const COMP_KEY = "salary-expectation";

const BANK = [
  { key: "first-name", question: "First name", labels: ["first name"], policy: "fill", comp: false, has_value: true },
  { key: "hobbies", question: "Hobbies", labels: ["hobbies", "interests"], policy: "always-ask", comp: false, has_value: false },
  { key: COMP_KEY, question: "Salary expectation", labels: ["salary"], policy: "never-fill", comp: true, has_value: true },
];

describe("POST /api/ext/bank", () => {
  let cfg: ReturnType<typeof testConfig>;
  let localData: () => JfResult;

  beforeEach(() => {
    cfg = testConfig();
    Object.assign(process.env, {
      JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN,
      JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root,
    });
    const data = { generated_at: "x", enums: { statuses: [], channels: [], apply_methods: [] }, contacts: [], bank: BANK, candidates: [], ignored: [], jobs: [] };
    localData = () => ok(JSON.stringify(data));
    setJfRunner(async (args) => (args[0] === "local-data" ? localData() : ok("")));
    resetEnumsCache();
    resetDataCache();
  });
  afterEach(() => {
    setJfRunner(null);
    resetEnumsCache();
    resetDataCache();
  });

  const post = (body: unknown = {}, headers: Record<string, string> = {}) =>
    new Request(`${BASE}/api/ext/bank`, {
      method: "POST", body: JSON.stringify(body),
      headers: { host: `127.0.0.1:${PORT}`, origin: EXT_ORIGIN, "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json", ...headers },
    });

  it("lists key, question, labels, policy and has_value, and nothing else", async () => {
    const res = await handleExtBank(post(), cfg);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; entries: Record<string, unknown>[] };
    expect(body.ok).toBe(true);
    expect(body.entries).toEqual([
      { key: "first-name", question: "First name", labels: ["first name"], policy: "fill", has_value: true },
      { key: "hobbies", question: "Hobbies", labels: ["hobbies", "interests"], policy: "always-ask", has_value: false },
    ]);
    for (const entry of body.entries) expect(Object.keys(entry).sort()).toEqual(["has_value", "key", "labels", "policy", "question"]);
  });

  it("carries no value key and omits the comp entry altogether", async () => {
    const text = await (await handleExtBank(post(), cfg)).text();
    expect(text).not.toContain('"value"');
    expect(text).not.toContain(COMP_KEY);
    expect(text).not.toContain("Salary");
  });

  it("is no-store", async () => {
    expect((await handleExtBank(post(), cfg)).headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a body with an unknown key", async () => {
    const res = await handleExtBank(post({ x: 1 }), cfg);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "request has an unknown key" });
  });

  it("is a bare 403 without the pair token", async () => {
    const res = await handleExtBank(post({}, { "x-jf-pair-token": "nope-nope-nope-nope-nope-nope-nope" }), cfg);
    expect(res.status).toBe(403);
  });

  it("answers 502 when the bank cannot be read", async () => {
    localData = () => ({ code: 2, stdout: "", stderr: "boom salary 100000" });
    resetDataCache();
    const res = await handleExtBank(post(), cfg);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "answer bank unavailable" });
    expect(text).not.toContain("100000");
  });
});
