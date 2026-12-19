import { HelpView } from "@local/components/HelpView";
import { Page } from "@local/components/Shell";
import { localConfig } from "@local/lib/config";
import { getData } from "@local/lib/data";
import { siteIsOn } from "@local/lib/documents-copy";
import { doctorData } from "@local/lib/doctor-route";
import { explain } from "@local/lib/explainers";
import { helpCommands, onboardSteps } from "@local/lib/help-data";

export const dynamic = "force-dynamic";

/** `/jf-help` opens this. The checks are the Doctor's own free ones (they share its 60 second cache, and bill nothing); nothing here exists on the hosted site. */
export default async function HelpPage() {
  const [doctor, commands, onboarding, data] = await Promise.all([doctorData(localConfig()).catch(() => null), helpCommands(), onboardSteps(), getData().catch(() => null)]);
  return (
    <Page title="Help" info={explain("help")} byline="What is missing on this machine, how to get going, and what every command does.">
      <HelpView checks={doctor?.checks ?? null} billed={doctor?.billed ?? null} commands={commands} onboarding={onboarding} siteOn={data === null || siteIsOn(data)} />
    </Page>
  );
}
