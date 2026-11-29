/** `partial`: a combined action did its first half and not the second; the form that sent it must not be sent again. */
export type Outcome = { tone: "ok" | "warn" | "error"; text: string[]; partial?: true };
export type ApiBody = { ok?: boolean; lines?: unknown; validate?: unknown; error?: unknown; partial?: unknown };

const NOT_RUN = -1;
export const FAILED = "That did not go through. Nothing was changed, or the change could not be confirmed; reload to check.";
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/** Turn an API reply into what the person sees. Anything but a clean validate (exit 0) is a visible warning. */
export function outcomeFor(status: number, body: ApiBody): Outcome {
  const lines = strings(body.lines);
  const saved = body.ok === false && typeof body.validate === "number" && body.validate !== NOT_RUN;
  if (saved && status < 400) {
    // The write landed and `jf index` did not: not a failed write, but the index needs a rebuild.
    return { tone: "warn", text: ["Saved, but the index could not be rebuilt. Run `uv run jf index`.", ...lines] };
  }
  if (status >= 400 || body.ok === false) {
    return { tone: "error", text: typeof body.error === "string" ? [body.error] : lines.length > 0 ? lines : [FAILED], ...(body.partial === true ? { partial: true as const } : {}) };
  }
  // `jf tailor-finalize` reports a guard or comp hit that appeared after the link was minted as a `note:` line; the job did move.
  if (body.validate === 0 && lines.some((line) => line.startsWith("note:"))) {
    return { tone: "warn", text: ["Saved, but jf reported something to check before you commit.", ...lines] };
  }
  if (body.validate === 0) return { tone: "ok", text: ["Saved.", ...lines] };
  const detail = body.validate === NOT_RUN ? "validate did not run" : typeof body.validate === "number" ? `jf validate reported problems (exit ${body.validate})` : "validate did not report a result";
  return { tone: "warn", text: [`Saved, but ${detail}. Run \`uv run jf validate\` before you commit.`, ...lines] };
}
