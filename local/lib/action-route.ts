import { ActionError, runAction, type ActionRequest } from "./actions";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { jsonResponse } from "./http";
import { APPLY_HOLDS_DOCUMENTS, applyActive, withWriteGate } from "./runner";

const MAX_BODY_BYTES = 120_000;
const JF_UNAVAILABLE = "jf could not be run";
const NOT_RUN = -1;

/**
 * A read that cannot exceed the cap: the declared length is checked first, then the bytes actually streamed (a body with
 * no Content-Length is cancelled as soon as it passes the cap, not buffered whole).
 */
export async function readJson(req: Request): Promise<unknown> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) throw new ActionError("request is too large");
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new ActionError("request is too large");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new ActionError("request is not valid JSON");
  }
}

/** POST /api/action: authorize, validate, run through `jf`. Errors carry fixed or masked text only. */
export async function handleAction(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  // The claude child writes the tracker too: no second writer meanwhile, and no run starts while this write is in flight.
  return withWriteGate(async () => {
    try {
      const request = (await readJson(req)) as ActionRequest;
      if (request?.action === "tailor-finalize" && applyActive(request.job)) return jsonResponse({ ok: false, error: APPLY_HOLDS_DOCUMENTS }, 409); // Approve rewrites the files that run uploads
      const result = await runAction(request, undefined, "manager");
      // A failed write (nothing saved, validate not run) is a bad gateway; everything else reports what happened.
      return jsonResponse(result, !result.ok && result.validate === NOT_RUN ? 502 : 200);
    } catch (error) {
      if (error instanceof ActionError) return jsonResponse({ ok: false, error: error.message }, 400);
      return jsonResponse({ ok: false, error: JF_UNAVAILABLE }, 502);
    }
  }, (message) => jsonResponse({ ok: false, error: message }, 409));
}
