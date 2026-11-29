import { handleJobs, handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const GET = withConfig(handleJobs);
// The panel POSTs this route: Chrome sends `Origin` on every POST, and the origin gate needs it.
export const POST = withConfig(handleJobs);
export const OPTIONS = withConfig(handlePreflight);
