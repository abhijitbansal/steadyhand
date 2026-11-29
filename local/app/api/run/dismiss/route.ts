import { withConfig } from "@local/lib/ext-route";
import { handleRunDismiss } from "@local/lib/run-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleRunDismiss);
