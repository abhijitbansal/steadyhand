import { notFound } from "next/navigation";
import "@/app/c/[token]/case.css";
import { CasePreview } from "@local/components/CasePreview";
import { casePreviewOpen } from "@local/lib/draft-links";
import { loadCaseView } from "@local/lib/draft-preview";
import { loadView } from "@local/lib/view";

export const dynamic = "force-dynamic";

export default async function CasePreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { jobs, owner, site_on: siteOn } = (await loadView()).data;
  const job = jobs.find((j) => j.id === id);
  if (!job || !casePreviewOpen(job.status, siteOn)) notFound(); // with the site off there is no case page to preview
  const result = await loadCaseView(id);
  if (result.ok) return <CasePreview jobId={id} view={result.view} owner={owner} />;
  return (
    <main className="mc" id="main">
      <h1>Case page preview</h1>
      <p role="alert" data-testid="case-preview-error">This draft cannot be previewed yet: {result.error}</p>
    </main>
  );
}
