"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { ATS_VENDORS } from "@local/lib/field-enums";
import { postJson } from "@local/lib/find-client";
import {
  MAX_RECORD_ANSWERS, canRecord, coverChoices, initialForm, recordBody, resumeFiles, submitRecord,
  type RecordForm, type RecordJob, type RecordOutcome,
} from "@local/lib/record-form";

// Only a tailored job: jf apply-record cannot move a pursue job to applied (the documents are approved first).
const SHOWN_STATUSES = new Set(["tailored"]);

export interface RecordViewProps {
  materials: readonly string[];
  /** The owner's file stem (`owner.file_stem`): the resume and cover names the form offers start with it; null without an owner file. */
  fileStem: string | null;
  enums: { apply_methods: readonly string[] };
  form: RecordForm;
  busy: boolean;
  outcome: RecordOutcome | null;
  idPrefix?: string;
  onChange: (next: RecordForm) => void;
  onSubmit: () => void;
}

function Select({ id, name, label, value, options, onValue }: {
  id: string; name: string; label: string; value: string; options: readonly { value: string; label: string; disabled?: boolean }[]; onValue: (value: string) => void;
}) {
  return (
    <div className="lm-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} name={name} value={value} onChange={(e) => onValue(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
    </div>
  );
}

/** Presentation only, so a test can render each state. */
export function RecordView({ materials, fileStem, enums, form, busy, outcome, idPrefix = "record", onChange, onSubmit }: RecordViewProps) {
  const set = (patch: Partial<RecordForm>) => onChange({ ...form, ...patch });
  const setAnswer = (index: number, patch: Partial<{ label: string; value: string }>) =>
    set({ answers: form.answers.map((a, i) => (i === index ? { ...a, ...patch } : a)) });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };
  const resumes = resumeFiles(materials, fileStem);
  return (
    <form className="lm-form lm-record" aria-label="Record application" data-testid="record-form" onSubmit={submit}>
      <p className="lm-form-title">Record application</p>
      <p className="lm-hint">Submitted this application yourself, outside the panel? Say which files you sent and where, and jf records it as applied.</p>
      <Select id={`${idPrefix}-resume`} name="resume" label="Resume" value={form.resume} onValue={(resume) => set({ resume })}
        options={resumes.length === 0 ? [{ value: "", label: "No resume PDF in the job folder", disabled: true }] : resumes.map((name) => ({ value: name, label: name }))} />
      <Select id={`${idPrefix}-cover`} name="cover" label="Cover letter" value={form.cover} onValue={(cover) => set({ cover })} options={coverChoices(materials, fileStem)} />
      <Select id={`${idPrefix}-method`} name="method" label="Method" value={form.method} onValue={(method) => set({ method })} options={enums.apply_methods.map((m) => ({ value: m, label: m }))} />
      <Select id={`${idPrefix}-ats`} name="ats" label="ATS" value={form.ats} onValue={(ats) => set({ ats })} options={ATS_VENDORS.map((v) => ({ value: v, label: v }))} />
      <div className="lm-field">
        <label htmlFor={`${idPrefix}-url`}>Application page address</label>
        <input id={`${idPrefix}-url`} name="form_url" type="url" required value={form.formUrl} onChange={(e) => set({ formUrl: e.target.value })} />
      </div>
      <fieldset className="lm-record-answers">
        <legend className="lm-hint">Answers you typed yourself (optional, at most {MAX_RECORD_ANSWERS})</legend>
        {form.answers.map((a, index) => (
          <div className="lm-form lm-record-answer" key={index}>
            <div className="lm-field">
              <label htmlFor={`${idPrefix}-q${index}`}>Question {index + 1}</label>
              <input id={`${idPrefix}-q${index}`} name={`answer-label-${index}`} type="text" value={a.label} onChange={(e) => setAnswer(index, { label: e.target.value })} />
            </div>
            <div className="lm-field">
              <label htmlFor={`${idPrefix}-a${index}`}>Your answer {index + 1}</label>
              <input id={`${idPrefix}-a${index}`} name={`answer-value-${index}`} type="text" value={a.value} onChange={(e) => setAnswer(index, { value: e.target.value })} />
            </div>
            <button type="button" onClick={() => set({ answers: form.answers.filter((_, i) => i !== index) })}>Remove</button>
          </div>
        ))}
        <button type="button" data-testid="record-add-answer" disabled={form.answers.length >= MAX_RECORD_ANSWERS} onClick={() => set({ answers: [...form.answers, { label: "", value: "" }] })}>Add an answer</button>
      </fieldset>
      <div className="lm-field">
        <label><input type="checkbox" name="confirmed" checked={form.confirmed} onChange={(e) => set({ confirmed: e.target.checked })} /> I already submitted this application</label>
      </div>
      <p className="lm-buttons">
        <button type="submit" className="lm-primary" data-testid="record-submit" disabled={busy || !canRecord(form)}>{busy ? "Recording..." : "Record application"}</button>
      </p>
      {outcome && (
        <div className="lm-hint" role={outcome.tone === "error" ? "alert" : "status"} data-tone={outcome.tone} data-testid="record-outcome">
          {outcome.text.map((line, i) => <p key={i}>{line}</p>)}
          {outcome.missing && <ul className="lm-list">{outcome.missing.map((m, i) => <li key={i}>{m}</li>)}</ul>}
        </div>
      )}
    </form>
  );
}

/**
 * Record an application from the manager (the job page's Stage section): the same record the panel makes, for a
 * submission made elsewhere. Shown while the job is tailored, and for the one answer right after it records.
 */
export function RecordApplication({ csrf, job, enums, fileStem }: { csrf: string; job: RecordJob; enums: { apply_methods: readonly string[] }; fileStem: string | null }) {
  const router = useRouter();
  const idPrefix = useId();
  const [form, setForm] = useState<RecordForm>(() => initialForm(job, enums, fileStem));
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<RecordOutcome | null>(null);
  if (!SHOWN_STATUSES.has(job.status) && !outcome?.done) return null;

  async function send() {
    setBusy(true);
    const result = await submitRecord(postJson, csrf, recordBody(job.id, form));
    setOutcome(result);
    setBusy(false);
    if (result.done) router.refresh(); // the job is applied now: re-read the page
  }

  if (outcome?.done) return <p role="status" data-tone={outcome.tone} data-testid="record-done">{outcome.text.join(" ")}</p>;
  return (
    <details className="lm-record-open" data-testid="record-disclosure">
      <summary>Submitted it? Record it and move to Applied</summary>
      <RecordView materials={job.materials} fileStem={fileStem} enums={enums} form={form} busy={busy} outcome={outcome} idPrefix={idPrefix} onChange={setForm} onSubmit={() => void send()} />
    </details>
  );
}
