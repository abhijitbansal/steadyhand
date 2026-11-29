// file-actions.js: a job's resume and cover letter in one click. Download saves the file in the browser's download folder under its own
// name (the "downloads" permission, for this single call); Show in Finder asks the manager to reveal it in the job folder; Copy path puts the
// file's path on the clipboard for an upload dialog. Only a file whose name is a resume or cover letter name (attach-slots.js) is offered.
//
// Download and Copy path go through the manager's upload gate (the job is tailored, ready and, when the site is on, its case-study link is live), so a file saved
// for a manual upload is never one whose link is not live yet. Show in Finder reveals what is in the folder and carries no path back.
// Each action returns null on success or a short message; a path is handed to the clipboard and dropped: never stored, never rendered.

import { ApiError } from "./api.js";
import { COVER_NAME, RESUME_NAME } from "./attach-slots.js";
import { describeFailure } from "./fill-actions.js";

export const FILE_TOO_LARGE = "That file is too large to download from the panel. Use Show in Finder, or open the job in the manager.";
export const FILE_MISSING = "That file is not available.";
export const SAVE_FAILED = "Could not save the file.";
const REVEAL_UNANSWERED = "The manager did not answer, so nothing was opened.";
const CLIPBOARD_GONE = "Copy failed: the clipboard was not available.";

/** The names the three buttons are offered for: the resume PDF and the cover letter PDF or text (the same patterns the upload gate uses). */
export const isSentFile = (name) => RESUME_NAME.test(name) || COVER_NAME.test(name);

const mimeOf = (name) => (name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "text/plain");

/** The server's own sentence when it gave one (a gate refusal, an unsupported platform), else null. */
const serverSentence = (error) => (error instanceof ApiError && error.kind === "http" && typeof error.body?.error === "string" ? error.body.error : null);

export function createFileActions(app) {
  const { deps } = app;

  /** Fetches the file through the upload gate and hands it to the browser's downloads, named as it is in the job folder. */
  async function downloadFile(job, name) {
    if (!isSentFile(name)) return FILE_MISSING;
    let buffer;
    try {
      buffer = await app.client.uploadFile(job.id, name);
    } catch (error) {
      if (error instanceof ApiError && error.status === 413) return FILE_TOO_LARGE;
      if (error instanceof ApiError && error.status === 404) return FILE_MISSING;
      return serverSentence(error) ?? describeFailure(error, "Download failed");
    }
    const url = deps.createObjectUrl(new Blob([buffer], { type: mimeOf(name) }));
    try {
      await deps.chrome.downloads.download({ url, filename: name, saveAs: false, conflictAction: "overwrite" });
      return null;
    } catch {
      return SAVE_FAILED;
    } finally {
      deps.scheduleRevoke(() => deps.revokeObjectUrl(url)); // the browser has read it, or never will
    }
  }

  async function revealFile(job, name) {
    if (!isSentFile(name)) return FILE_MISSING;
    try {
      await app.client.reveal(job.id, name);
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "http") return REVEAL_UNANSWERED;
      return serverSentence(error) ?? describeFailure(error, "Show in Finder failed");
    }
  }

  /** The path goes to the clipboard and nowhere else. */
  async function copyFilePath(job, name) {
    if (!isSentFile(name)) return FILE_MISSING;
    let path = "";
    try {
      const answer = await app.client.filePath(job.id, name);
      path = typeof answer?.path === "string" ? answer.path : "";
      if (path === "") return FILE_MISSING;
      await deps.clipboard.writeText(path);
      return null;
    } catch (error) {
      if (!(error instanceof ApiError)) return CLIPBOARD_GONE;
      return serverSentence(error) ?? (error.kind === "http" ? describeFailure(error, "Copy path failed") : REVEAL_UNANSWERED);
    } finally {
      path = "";
    }
  }

  return { downloadFile, revealFile, copyFilePath };
}
