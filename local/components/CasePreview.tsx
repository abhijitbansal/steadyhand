import { CaseBody } from "@/components/case/CaseBody";
import { Documents } from "@/components/case/Documents";
import { ContactBanner, TopBar } from "@/components/case/Frame";
import { contactLinks } from "@/lib/contact";
import { draftPdfHref } from "@local/lib/draft-links";
import type { CaseView } from "@local/lib/draft-preview";
import type { LocalOwner } from "@local/lib/types";

const BANNER = "Preview on your machine. Not published. The hosted page also has its fixed section on how the system works. Close this tab to go back.";

/** The hosted company case page's own body, fed from the draft. There is no token yet, so nothing here is a live link to this draft. */
export function CasePreview({ jobId, view, owner }: { jobId: string; view: CaseView; owner: LocalOwner | null }) {
  const name = owner?.display_name ?? "";
  const links = contactLinks({ contactEmail: owner?.contact_email ?? null, website: owner?.website ?? null, linkedin: owner?.linkedin ?? null });
  // `jf draft-preview` sends showSystem (case.yaml's show_system; false removes the timeline row, as on the hosted page) but no coverPdf, and an older `jf` sends neither showSystem nor highlights: the preview then shows the timeline row and none of the system row.
  const dossier = { ...view, kind: "company" as const, showSystem: view.showSystem ?? true, coverPdf: view.coverPdf ?? false, highlights: view.highlights ?? [] };
  return (
    <main className="case">
      <p className="lm-case-banner" role="note" data-testid="case-preview-banner">{BANNER}</p>
      <TopBar name={name} right={`For ${view.company} · ${view.appliedMonth}`} />
      <ContactBanner name={name} links={links} />
      <CaseBody
        dossier={dossier}
        intro={view.intro}
        now=""
        name={name}
        links={links}
        replay={null}
        system={null}
        documents={<Documents token="preview" previewPdfHref={draftPdfHref(jobId, "resume")} resume={view.resume} cover={view.cover} />}
      />
    </main>
  );
}
