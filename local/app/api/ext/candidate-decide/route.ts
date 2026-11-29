import { handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";
import { handleExtCandidateDecide } from "@local/lib/ext-find";

export const dynamic = "force-dynamic";

// POST only, like the run routes: Chrome sends `Origin` on every POST, and the origin gate needs it.
export const POST = withConfig(handleExtCandidateDecide);
export const OPTIONS = withConfig(handlePreflight);
