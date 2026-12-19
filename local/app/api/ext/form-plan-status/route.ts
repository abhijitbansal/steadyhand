import { handlePreflight } from "@local/lib/ext";
import { handleExtFormPlanStatus } from "@local/lib/ext-form-plan";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleExtFormPlanStatus);
export const OPTIONS = withConfig(handlePreflight);
