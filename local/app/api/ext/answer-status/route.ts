import { handlePreflight } from "@local/lib/ext";
import { handleExtAnswerStatus } from "@local/lib/ext-answer";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleExtAnswerStatus);
export const OPTIONS = withConfig(handlePreflight);
