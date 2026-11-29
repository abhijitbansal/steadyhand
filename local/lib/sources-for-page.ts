import { sourcesFor } from "@/lib/sources";
import type { LocalData } from "./types";

/** job id -> how the job was found, for the dashboard's found-via chip. The manager is the owner's own view, so it always reads the owner rows (the hosted page passes the same from its owner bundle). */
export function ownerSources(data: LocalData): Record<string, string[]> {
  return sourcesFor("owner", () => data.jobs) ?? {};
}
