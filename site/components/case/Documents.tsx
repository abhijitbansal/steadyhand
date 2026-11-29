"use client";

import { useState } from "react";
import { downloadName } from "@/lib/download-name";
import type { Block } from "@/lib/types";
import { Blocks } from "./Blocks";

type TabId = "resume" | "cover";

/** File names the downloads are saved under (from downloadName); `cover` is null when the link serves no cover PDF. */
export interface DocumentDownloads { resume: string; cover: string | null }

const DOWNLOAD: Record<TabId, { path: string; label: string }> = {
  resume: { path: "resume.pdf", label: "Download resume (PDF)" },
  cover: { path: "cover.pdf", label: "Download cover letter (PDF)" },
};

export function Documents({ token, resume, cover, downloads, fileStem, previewPdfHref }: {
  token: string; resume: Block[]; cover: Block[] | null; downloads?: DocumentDownloads;
  /** The owner's file stem (identity.json): names the resume `<stem>-Resume.pdf` when no `downloads` are given. */ fileStem?: string | null;
  /** Only the manager's preview: it opens the draft, and never downloads it under the real file's name. */ previewPdfHref?: string;
}) {
  const [active, setActive] = useState<TabId>("resume");
  const [expanded, setExpanded] = useState(false);
  const tabs: { id: TabId; label: string; blocks: Block[] }[] = [{ id: "resume", label: "Resume", blocks: resume }];
  if (cover) tabs.push({ id: "cover", label: "Cover letter", blocks: cover });
  return (
    <section className="documents" data-testid="documents" aria-labelledby="documents-label">
      <h2 className="label" id="documents-label">Documents</h2>
      <div className="doc-bar">
        <div role="tablist" aria-label="Documents">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={active === tab.id}
              aria-controls={`panel-${tab.id}`}
              onClick={() => setActive(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {previewPdfHref
          ? <a className="download" href={previewPdfHref} target="_blank" rel="noreferrer noopener">Open draft resume (PDF)</a>
          : tabs.map((tab) => {
              const name = downloads ? downloads[tab.id] : tab.id === "resume" ? downloadName("resume", null, null, fileStem ?? null) : null;
              if (!name) return null;
              return (
                <a key={tab.id} className="download" href={`/c/${token}/${DOWNLOAD[tab.id].path}`} download={name} hidden={active !== tab.id}>
                  {DOWNLOAD[tab.id].label}
                </a>
              );
            })}
      </div>
      {tabs.map((tab) => (
        <div key={tab.id} role="tabpanel" id={`panel-${tab.id}`} aria-labelledby={`tab-${tab.id}`} hidden={active !== tab.id} className={expanded ? "doc" : "doc collapsed"}>
          <Blocks blocks={tab.blocks} />
        </div>
      ))}
      <button type="button" className="ctl doc-toggle" aria-expanded={expanded} aria-controls={`panel-${active}`} onClick={() => setExpanded((e) => !e)}>
        {expanded ? "Show less" : `Show full ${tabs.find((t) => t.id === active)!.label.toLowerCase()}`}
      </button>
    </section>
  );
}
