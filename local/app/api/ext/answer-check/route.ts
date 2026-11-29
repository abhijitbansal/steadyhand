import { handlePreflight } from "@local/lib/ext";
import { handleExtAnswerCheck } from "@local/lib/ext-answer";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleExtAnswerCheck);
export const OPTIONS = withConfig(handlePreflight);
