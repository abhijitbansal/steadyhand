import { PairCard } from "@local/components/PairCard";
import { Page } from "@local/components/Shell";
import { pairToken } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { explain } from "@local/lib/explainers";
import { EXTENSION_ID } from "@local/lib/extension-id";

export const dynamic = "force-dynamic";

/**
 * The one page that may carry the pairing token. The proxy has already required the UI cookie, and next.config sends
 * `Cache-Control: private, no-store` on every path. Nothing else (JSON route, local-data, log, error) returns it.
 */
export default async function PairPage() {
  const cfg = localConfig();
  const token = await pairToken(cfg.pairTokenFile);
  return (
    <Page title="Pair the extension" info={explain("pair")} byline="Paste these into the extension panel's Connection section.">
      <PairCard server={`http://127.0.0.1:${cfg.port}`} token={token} extensionId={EXTENSION_ID} />
    </Page>
  );
}
