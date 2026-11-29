import { handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";
import { handleExtRun } from "@local/lib/ext-run";

export const dynamic = "force-dynamic";

// POST only, like link-check: Chrome sends `Origin` on every POST, and the origin gate needs it. A route that starts a billed run is never a GET.
export const POST = withConfig(handleExtRun);
export const OPTIONS = withConfig(handlePreflight);
