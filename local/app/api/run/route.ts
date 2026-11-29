import { withConfig } from "@local/lib/ext-route";
import { handleRun } from "@local/lib/run-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleRun);
