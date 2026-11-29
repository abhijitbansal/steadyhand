import type { GitStatus } from "./git-status";
import { sharedState } from "./shared-state";

/**
 * The 20-second `jf git status` cache. It lives apart from git-route.ts so the code that writes the tracker (actions.ts) can
 * drop it without importing the route, which imports actions.
 */
export const gitStatusCache = sharedState("git-status-cache", () => ({ at: 0, status: null as GitStatus | null }));

export function resetGitStatusCache(): void {
  gitStatusCache.at = 0;
  gitStatusCache.status = null;
}
