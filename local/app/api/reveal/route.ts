import { withConfig } from "@local/lib/ext-route";
import { handleReveal } from "@local/lib/reveal";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleReveal);
