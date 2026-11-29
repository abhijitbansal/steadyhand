export type CopyStatus = "idle" | "copied" | "failed";

/** Same-width placeholder for every token: the mask must not reveal the token's length. */
export const MASK = "••••••••••••";

/** Writes to the clipboard and reports the outcome; never throws (a missing or refused clipboard is "failed"). */
export async function copyText(clipboard: { writeText(text: string): Promise<void> } | undefined, text: string): Promise<CopyStatus> {
  if (!clipboard) return "failed";
  try {
    await clipboard.writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
}
