import { handleFillPlan, handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleFillPlan);
export const OPTIONS = withConfig(handlePreflight);
