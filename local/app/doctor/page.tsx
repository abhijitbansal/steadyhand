import { DoctorView } from "@local/components/DoctorView";
import { Page } from "@local/components/Shell";
import { csrfToken } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { doctorData } from "@local/lib/doctor-route";
import { explain } from "@local/lib/explainers";
import { cachedAvailability, getRunStatus } from "@local/lib/runner";

export const dynamic = "force-dynamic";

const CHECKS_FAILED = "The checks could not run. Press Check again to try once more.";

/**
 * What this machine and workspace have, and whether they are ready for a Claude run. The free checks never use Claude and write nothing;
 * the billed check is a button. A check's detail is built from parsed fields (doctor.ts), and the page never receives the pairing token,
 * a link token or an answer value: it renders the check rows and the billed result only.
 */
export default async function DoctorPage() {
  const cfg = localConfig();
  const outcome = await doctorData(cfg).then((data) => ({ ok: true as const, ...data }), () => ({ ok: false as const }));
  return (
    <Page title="Doctor" info={explain("doctor")} byline="Checks that the tools, the workspace and the connections the manager depends on are in place, and what to do when one is not.">
      <DoctorView
        checks={outcome.ok ? outcome.checks : []}
        billed={outcome.ok ? outcome.billed : null}
        csrf={csrfToken(cfg)}
        runAvailability={await cachedAvailability("doctor", cfg)}
        initialRun={getRunStatus()}
        initialError={outcome.ok ? null : CHECKS_FAILED}
      />
    </Page>
  );
}
