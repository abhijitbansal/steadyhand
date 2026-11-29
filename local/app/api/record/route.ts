import { withConfig } from "@local/lib/ext-route";
import { handleRecordApplication } from "@local/lib/record-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleRecordApplication);
