import { headers } from "next/headers";
import { forbidden } from "next/navigation";
import { ACCESS_JWT_HEADER, AccessDenied, verifyAccess } from "@/lib/access";
import { bandBars, fillDays, funnelBars, toBars, type Bar } from "@/lib/dashboard";
import { loadBundle, publicBundle } from "@/lib/data";
import { humanOpensPerDay, linkStats, ownerNets, recentOpens, type LinkStat, type OwnerNet, type RecentOpen } from "@/lib/db";
import { networkKey, VISITOR_IP_HEADER } from "@/lib/ip";
import { siteEnv } from "@/lib/env";
import { explain } from "@/lib/explainers";
import { dismissedRows } from "@/lib/history";
import { cardLinksFor } from "@/lib/links";
import { sourcesFor } from "@/lib/sources";
import { todayIn } from "@/lib/time";
import { Contacts } from "@/components/mc/Contacts";
import { JobDetail } from "@/components/mc/JobDetail";
import { LinkAnalytics } from "@/components/mc/LinkAnalytics";
import { LinkList } from "@/components/mc/LinkList";
import { Visits } from "@/components/mc/Visits";
import { OpensChart } from "@/components/mc/OpensChart";
import { Block } from "@/components/mc/Block";
import { Footer } from "@/components/Footer";
import { MissionControlView } from "@/components/mc/MissionControlView";
import { ThemeSwitch } from "@/components/ThemeSwitch";

export const dynamic = "force-dynamic";

const OPENS_WINDOW_DAYS = 30;
const RECENT_VISITS = 50;
const MS_PER_DAY = 86_400_000;

async function viewer() {
  const env = siteEnv();
  const token = (await headers()).get(ACCESS_JWT_HEADER);
  try {
    return await verifyAccess(token, { teamDomain: env.accessTeamDomain, aud: env.accessAud, ownerEmail: env.ownerEmail });
  } catch (error) {
    if (error instanceof AccessDenied) {
      // Server-side log only; the response is a bare 403.
      console.warn(`mc denied: ${error.name}: ${error.message}`);
      forbidden();
    }
    throw error;
  }
}

async function stats(): Promise<LinkStat[] | null> {
  try {
    return await linkStats(siteEnv().db);
  } catch (error) {
    console.error(`mc link stats failed: ${(error as Error).message}`);
    return null;
  }
}

async function opensByDay(): Promise<Bar[] | null> {
  const today = new Date().toISOString().slice(0, 10);
  const since = new Date(Date.now() - (OPENS_WINDOW_DAYS - 1) * MS_PER_DAY).toISOString().slice(0, 10);
  try {
    return fillDays(await humanOpensPerDay(siteEnv().db, since), today, OPENS_WINDOW_DAYS);
  } catch (error) {
    console.error(`mc opens per day failed: ${(error as Error).message}`);
    return null;
  }
}

async function visitData(): Promise<{ nets: OwnerNet[] | null; recent: RecentOpen[] | null }> {
  try {
    const db = siteEnv().db;
    const [nets, recent] = await Promise.all([ownerNets(db), recentOpens(db, RECENT_VISITS)]);
    return { nets, recent };
  } catch (error) {
    console.error(`mc visits failed: ${(error as Error).message}`);
    return { nets: null, recent: null };
  }
}

export default async function MissionControl() {
  const { tier } = await viewer();
  const shared = loadBundle("shared");
  // Tokens are secret capabilities: they are read from the owner bundle for the owner tier only.
  const cardLinks = cardLinksFor(tier, () => loadBundle("owner").jobs);
  // How a job was found is owner data too: read from the owner bundle for the owner tier only.
  // History is owner data: the dismissed list is built from the owner bundle for the owner tier only. A bundle without `history` counts as empty.
  const sources = sourcesFor(tier, () => loadBundle("owner").jobs);
  const dismissed = tier === "owner" ? dismissedRows(loadBundle("owner").jobs) : undefined;
  return (
    <>
      <MissionControlView
        tier={tier}
        shared={shared}
        funnel={funnelBars(publicBundle)}
        bands={bandBars(shared.jobs)}
        byStatus={toBars(publicBundle.by_status)}
        bySource={toBars(publicBundle.by_source)}
        asOfWeek={publicBundle.as_of_week}
        today={todayIn()}
        cardLinks={cardLinks}
        sources={sources}
        dismissed={dismissed}
        linksSlot={tier === "owner" ? <OwnerLinks /> : undefined}
        ownerSlot={tier === "owner" ? <OwnerSections /> : undefined}
        themeSwitch={<ThemeSwitch />}
      />
      <Footer />
    </>
  );
}

async function OwnerLinks() {
  const [linkRows, opens] = await Promise.all([stats(), opensByDay()]);
  return (
    <>
      <Block id="case-links" title="Case-study links" hint="Open and PDF here do not count as visits." info={explain("case-links")}>
        <LinkList stats={linkRows} />
      </Block>
      <Block id="link-activity" title="Link activity" info={explain("link-activity")}>
        <OpensChart bars={opens} />
      </Block>
    </>
  );
}

async function OwnerSections() {
  const owner = loadBundle("owner");
  return (
    <>
      <Block id="link-analytics" title="Link analytics" info={explain("link-analytics")}>
        <LinkAnalytics stats={await stats()} now={Date.now()} />
      </Block>
      <Block id="visits" title="Visits" info={explain("visits")}>
        <Visits current={networkKey((await headers()).get(VISITOR_IP_HEADER))} {...await visitData()} />
      </Block>
      <Block id="contacts" title="Contacts" count={owner.contacts.length} info={explain("contacts")}>
        <Contacts contacts={owner.contacts} />
      </Block>
      <Block id="job-detail" title="Job detail" info={explain("job-detail")}>
        <div className="job-details">
          {owner.jobs.filter((j) => j.status !== "skip").map((j) => <JobDetail key={j.id} job={j} />)}
        </div>
      </Block>
    </>
  );
}
