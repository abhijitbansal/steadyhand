import { withConfig } from "@local/lib/ext-route";
import { handleRunStatus } from "@local/lib/run-route";

export const dynamic = "force-dynamic";

export const GET = withConfig(handleRunStatus);
