import type { LocalConfig } from "./config";
import { getData } from "./data";
import { actionBody, json, serve } from "./ext";
import { readJsonBody } from "./ext-input";

const BAD_GATEWAY = 502;
const MSG_BANK = "answer bank unavailable";

/**
 * POST /api/ext/bank {}: the question bank as a list for the panel's Answers tab. Key, question, labels, policy and whether
 * a value is stored; never a value, and the `comp: true` entry is not listed at all. A value is copied one key at a time
 * through `/api/ext/value`.
 */
export const handleExtBank = (req: Request, cfg: LocalConfig) =>
  serve(req, cfg, async () => {
    actionBody(await readJsonBody(req), []);
    let bank;
    try {
      bank = (await getData()).bank;
    } catch {
      return json({ error: MSG_BANK }, BAD_GATEWAY);
    }
    return json({
      ok: true,
      entries: bank.filter((row) => !row.comp).map((row) => ({ key: row.key, question: row.question, labels: row.labels, policy: row.policy, has_value: row.has_value })),
    });
  });
