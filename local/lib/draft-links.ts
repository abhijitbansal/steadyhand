/** Where the manager serves a draft for review. Pure, so client components can build the addresses. */
export type DraftDoc = "resume" | "cover";

/** The statuses with an open draft or approved documents to look at. */
export const DRAFT_OPEN_STATUSES: ReadonlySet<string> = new Set(["pursue", "tailored"]);

/** Whether the case page preview opens for a job in this status: the site must be on (`site_on`; absent reads as on). */
export const casePreviewOpen = (status: string, siteOn: boolean | undefined): boolean => siteOn !== false && DRAFT_OPEN_STATUSES.has(status);

export const draftPdfHref = (jobId: string, doc: DraftDoc): string => `/api/draft-pdf?job=${encodeURIComponent(jobId)}&doc=${doc}`;
export const casePreviewHref = (jobId: string): string => `/jobs/${encodeURIComponent(jobId)}/case-preview`;
