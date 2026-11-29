import { handleRecord, handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleRecord);
export const OPTIONS = withConfig(handlePreflight);
