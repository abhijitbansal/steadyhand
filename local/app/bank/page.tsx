import { BankTable } from "@local/components/BankTable";
import { Page } from "@local/components/Shell";
import { csrfToken } from "@local/lib/auth";
import { POLICIES } from "@local/lib/bank-route";
import { localConfig } from "@local/lib/config";
import { getData } from "@local/lib/data";
import { explain } from "@local/lib/explainers";

export const dynamic = "force-dynamic";

// Keys, questions, labels and policy only. A value never reaches this page's HTML or props: it comes from the one Show route, on a click.
export default async function BankPage() {
  const { bank } = await getData();
  return (
    <Page title="Answer bank" info={explain("bank")} byline="Standing application answers. Press Show to see one answer; the compensation answer is never shown here.">
      <BankTable rows={bank} csrf={csrfToken(localConfig())} policies={[...POLICIES]} />
    </Page>
  );
}
