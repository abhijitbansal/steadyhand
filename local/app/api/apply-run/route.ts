import { handleApplyRun } from "@local/lib/ext-apply-run";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const GET = withConfig(handleApplyRun);
export const POST = withConfig(handleApplyRun);
