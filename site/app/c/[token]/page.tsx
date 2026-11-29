import { headers } from "next/headers";
import { notFound } from "next/navigation";
import replay from "@/content/replay.json";
import story from "@/content/story.json";
import { CaseBody } from "@/components/case/CaseBody";
import { Documents } from "@/components/case/Documents";
import { downloadName } from "@/lib/download-name";
import { CONTACT_LINKS, displayName, fileStem } from "@/lib/identity";
import { ContactBanner, TopBar } from "@/components/case/Frame";
import { publicBundle } from "@/lib/data";
import { findActiveLink, recordOpen } from "@/lib/db";
import { loadDossier } from "@/lib/dossier";
import { siteEnv } from "@/lib/env";
import { TOKEN_RE, classifyOpen } from "@/lib/scanners";
import { VISITOR_IP_HEADER } from "@/lib/ip";
import type { ReplayData, StoryContent } from "@/lib/types";
import { mono, sans } from "./fonts";
import "./case.css";

export const dynamic = "force-dynamic";

const copy = story as StoryContent;
const replayData = replay as unknown as ReplayData;

export default async function CaseStudy({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ preview?: string }>;
}) {
  const { token } = await params;
  if (!TOKEN_RE.test(token)) notFound();
  const env = siteEnv();
  const link = await findActiveLink(env.db, token); // a D1 failure throws to error.tsx: never render without revocation state
  if (!link) notFound();
  const dossier = await loadDossier(env.db, token);
  if (!dossier) notFound();

  if ((await searchParams).preview !== "1") {
    const requestHeaders = await headers();
    const ua = requestHeaders.get("user-agent");
    const ip = requestHeaders.get(VISITOR_IP_HEADER);
    const asn = typeof env.cf?.asn === "number" ? env.cf.asn : null;
    const country = typeof env.cf?.country === "string" ? env.cf.country : null;
    env.ctx.waitUntil(
      recordOpen(env.db, { token, ua, asn, country, cls: classifyOpen({ ua, asn }), ip }).catch((error) =>
        console.error(`open log failed: ${(error as Error).message}`),
      ),
    );
  }

  const company = dossier.kind === "company" ? dossier : null;
  return (
    <main className={`case ${sans.variable} ${mono.variable}`}>
      <TopBar name={displayName} right={company ? `For ${company.company} · ${company.appliedMonth}` : `Case study · ${dossier.appliedMonth}`} />
      <ContactBanner name={displayName} links={CONTACT_LINKS} />
      <CaseBody
        dossier={dossier}
        intro={link.intro.trim()}
        now={copy.now}
        headline={copy.headline}
        name={displayName}
        links={CONTACT_LINKS}
        replay={company ? null : replayData}
        system={{ token, story: copy, counts: publicBundle }}
        documents={
          <Documents
            token={token}
            resume={dossier.resume}
            cover={company ? company.cover : null}
            fileStem={fileStem}
            downloads={{
              resume: downloadName("resume", company?.company ?? null, company?.role ?? null, fileStem),
              cover: company?.coverPdf ? downloadName("cover", company.company, company.role, fileStem) : null,
            }}
          />
        }
      />
    </main>
  );
}
