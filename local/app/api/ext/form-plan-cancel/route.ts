import { handlePreflight } from "@local/lib/ext";
import { handleExtFormPlanCancel } from "@local/lib/ext-form-plan";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleExtFormPlanCancel);
export const OPTIONS = withConfig(handlePreflight);
