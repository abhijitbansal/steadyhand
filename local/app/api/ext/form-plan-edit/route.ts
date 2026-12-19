import { handlePreflight } from "@local/lib/ext";
import { handleExtFormPlanEdit } from "@local/lib/ext-form-plan";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleExtFormPlanEdit);
export const OPTIONS = withConfig(handlePreflight);
