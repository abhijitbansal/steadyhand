import { handlePreflight } from "@local/lib/ext";
import { handleExtAnswer } from "@local/lib/ext-answer";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

// POST only, like run: Chrome sends `Origin` on every POST, and the origin gate needs it. A route that starts a billed run is never a GET.
export const POST = withConfig(handleExtAnswer);
export const OPTIONS = withConfig(handlePreflight);
