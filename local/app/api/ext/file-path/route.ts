import { handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";
import { handleExtFilePath } from "@local/lib/reveal";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleExtFilePath);
export const OPTIONS = withConfig(handlePreflight);
