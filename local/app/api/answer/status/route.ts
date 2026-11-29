import { handleAnswerStatus } from "@local/lib/answer-route";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleAnswerStatus);
