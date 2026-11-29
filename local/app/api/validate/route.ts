import { withConfig } from "@local/lib/ext-route";
import { handleValidate } from "@local/lib/validate-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleValidate);
