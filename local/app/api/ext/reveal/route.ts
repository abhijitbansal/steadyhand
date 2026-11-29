import { handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";
import { handleExtReveal } from "@local/lib/reveal";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleExtReveal);
export const OPTIONS = withConfig(handlePreflight);
