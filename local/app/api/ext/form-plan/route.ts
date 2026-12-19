import { handlePreflight } from "@local/lib/ext";
import { handleExtFormPlan } from "@local/lib/ext-form-plan";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

// POST only, like answer: Chrome sends `Origin` on every POST, and the origin gate needs it. A route that starts a billed run is never a GET.
export const POST = withConfig(handleExtFormPlan);
export const OPTIONS = withConfig(handlePreflight);
