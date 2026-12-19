"use client";

import { useMemo, useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { countsTone, registerTone, REGISTER_STATE } from "@/lib/labels";
import type { AttendanceCorrectionView, AttendanceStatusDef, RegisterEntry, RegisterView } from "@/lib/types";
import { Moment } from "@/components/moment";

interface Access { mark: boolean; submit: boolean; correct: boolean; reopen: boolean }
type Marks = Record<string, { statusId: string; remark: string }>;

const initial = (entries: RegisterEntry[]): Marks => Object.fromEntries(entries.map((e) => [e.enrollmentId, { statusId: e.status?.id ?? "", remark: e.remark ?? "" }]));

/**
 * One class register. Marks are chosen on the page and saved together; nothing is saved or submitted until asked.
 * A student left unmarked stays unmarked: it is never turned into absent or present.
 */
export function RegisterSheet({ schoolId, register, statuses, corrections, access }: { schoolId: string; register: RegisterView; statuses: AttendanceStatusDef[]; corrections: AttendanceCorrectionView[]; access: Access }) {
  const { run, busy, error, clear } = useMutation();
  const base = `/schools/${schoolId}/attendance/registers/${register.id}`;
  const editable = register.status !== "SUBMITTED" && access.mark;
  const active = statuses.filter((s) => s.active);
  const [marks, setMarks] = useState<Marks>(() => initial(register.entries));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [confirmIncomplete, setConfirmIncomplete] = useState(false);
  const [filter, setFilter] = useState("");
  const [correcting, setCorrecting] = useState<RegisterEntry | null>(null);
  const [reopening, setReopening] = useState(false);

  // When the server's copy changes (after a save, correction or reopening), take its values for the students that changed
  // and keep the rest of what is being typed, so a stale local value can never overwrite a recorded change.
  const [seen, setSeen] = useState(register.entries);
  if (seen !== register.entries) {
    const before = initial(seen);
    const after = initial(register.entries);
    setSeen(register.entries);
    setMarks((m) => Object.fromEntries(Object.keys(after).map((id) => [id, m[id] && before[id] && before[id].statusId === after[id].statusId && before[id].remark === after[id].remark ? m[id] : after[id]])));
  }
  const server = useMemo(() => initial(register.entries), [register.entries]);
  const changed = register.entries.filter((e) => (marks[e.enrollmentId]?.statusId ?? "") !== server[e.enrollmentId].statusId || (marks[e.enrollmentId]?.remark ?? "") !== server[e.enrollmentId].remark);
  const unmarked = register.entries.filter((e) => !marks[e.enrollmentId]?.statusId);
  const tally = active.map((s) => ({ s, n: register.entries.filter((e) => marks[e.enrollmentId]?.statusId === s.id).length })).filter((t) => t.n > 0);
  const shown = register.entries.filter((e) => e.student.name.toLowerCase().includes(filter.trim().toLowerCase()) || (e.student.admissionNumber ?? "").toLowerCase().includes(filter.trim().toLowerCase()));
  const set = (id: string, patch: Partial<{ statusId: string; remark: string }>) => setMarks((m) => ({ ...m, [id]: { ...m[id], ...patch } }));

  async function save() {
    const result = await run(
      "save", `${base}/entries`,
      { method: "PUT", json: { entries: changed.map((e) => ({ enrollmentId: e.enrollmentId, statusId: marks[e.enrollmentId].statusId || null, remark: marks[e.enrollmentId].remark || null })) } },
    );
    return result.ok;
  }
  async function submit() {
    if (changed.length > 0 && !(await save())) return;
    const result = await run("submit", `${base}/submit`, { json: { confirmIncomplete } });
    if (result.ok) setReviewing(false);
  }

  const statusName = (id: string) => statuses.find((s) => s.id === id)?.name ?? "";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{register.unit.name} · {register.date}{register.session ? ` · ${register.session}` : ""}</h1>
        <Badge tone={registerTone(register.state)}>{REGISTER_STATE[register.state]}</Badge>
      </div>
      <p className="-mt-3 text-sm text-foreground/70">
        {register.academicYear.name}
        {register.responsible && ` · Responsible: ${register.responsible.name}`}
        {` · Opened by ${register.createdBy ?? "—"}`}
        {register.submittedAt && <> · Submitted by {register.submittedBy ?? "—"} on <Moment value={register.submittedAt} /></>}
      </p>
      {register.status === "REOPENED" && <Alert tone="warn">This register was reopened: {register.reopenings.at(-1)?.reason}. Changes are recorded against that reason. Submit it again when you are done.</Alert>}
      {error && <Alert tone="error">{error}</Alert>}

      <dl aria-label="Register totals" className="grid grid-cols-2 gap-3 rounded-lg border border-foreground/15 p-4 text-sm sm:grid-cols-4">
        <div><dt className="text-xs text-foreground/60">Eligible students</dt><dd className="font-medium">{register.entries.length}</dd></div>
        <div><dt className="text-xs text-foreground/60">Marked</dt><dd className="font-medium">{register.entries.length - unmarked.length}</dd></div>
        <div><dt className="text-xs text-foreground/60">Not marked yet</dt><dd className="font-medium">{unmarked.length}</dd></div>
        <div><dt className="text-xs text-foreground/60">Unsaved changes</dt><dd className="font-medium">{editable ? changed.length : 0}</dd></div>
      </dl>

      {editable && (
        <Section title="Mark" description="Choose a status for each student. Use the bulk control only on the students you tick, or on those still unmarked.">
          <div className="flex flex-wrap items-end gap-3">
            <SelectField id="bulk-status" label="Status to apply" value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value)} options={Object.fromEntries(active.map((s) => [s.id, s.name]))} />
            <Button variant="secondary" disabled={!bulkStatus || picked.size === 0} onClick={() => { picked.forEach((id) => set(id, { statusId: bulkStatus })); setPicked(new Set()); }}>Apply to ticked students</Button>
            <Button variant="secondary" disabled={!bulkStatus || unmarked.length === 0} onClick={() => unmarked.forEach((e) => set(e.enrollmentId, { statusId: bulkStatus }))}>Mark all unmarked students{bulkStatus ? ` as ${statusName(bulkStatus)}` : ""}</Button>
            <TextField id="find-student" label="Find a student" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        </Section>
      )}

      <Section title="Students">
        <table aria-label="Register" className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-foreground/15">
              {editable && <th className="w-8 py-2"><input type="checkbox" aria-label="Tick all shown students" checked={shown.length > 0 && shown.every((e) => picked.has(e.enrollmentId))} onChange={(e) => setPicked(e.target.checked ? new Set(shown.map((s) => s.enrollmentId)) : new Set())} /></th>}
              <th className="py-2 font-medium">Student</th><th className="py-2 font-medium">Status</th>{(access.mark || access.correct) && <th className="py-2 font-medium">Remark</th>}{!editable && access.correct && register.status === "SUBMITTED" && <th className="py-2" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-foreground/10">
            {shown.map((e) => {
              const current = marks[e.enrollmentId] ?? { statusId: "", remark: "" };
              const def = statuses.find((s) => s.id === current.statusId);
              return (
                <tr key={e.enrollmentId}>
                  {editable && <td className="py-2"><input type="checkbox" aria-label={`Tick ${e.student.name}`} checked={picked.has(e.enrollmentId)} onChange={(ev) => setPicked((p) => { const n = new Set(p); if (ev.target.checked) n.add(e.enrollmentId); else n.delete(e.enrollmentId); return n; })} /></td>}
                  <td className="py-2">{e.student.name}{e.student.admissionNumber && <span className="text-foreground/60"> · {e.student.admissionNumber}</span>}</td>
                  <td className="py-2">
                    {editable ? (
                      <select aria-label={`Status for ${e.student.name}`} className="h-9 rounded-md border border-foreground/25 bg-transparent px-2 text-sm" value={current.statusId} onChange={(ev) => set(e.enrollmentId, { statusId: ev.target.value })}>
                        <option value="">Not marked</option>
                        {statuses.filter((s) => s.active || s.id === current.statusId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    ) : e.status ? <Badge tone={countsTone(e.status.countsAs)}>{e.status.name}</Badge> : <Badge>Not marked</Badge>}
                    {editable && def && <span className="ml-2"><Badge tone={countsTone(def.countsAs)}>{def.name}</Badge></span>}
                  </td>
                  {(access.mark || access.correct) && (
                    <td className="py-2">
                      {editable ? <input aria-label={`Remark for ${e.student.name}`} maxLength={200} className="h-9 w-full rounded-md border border-foreground/25 bg-transparent px-2 text-sm" value={current.remark} onChange={(ev) => set(e.enrollmentId, { remark: ev.target.value })} /> : (e.remark ?? "")}
                    </td>
                  )}
                  {!editable && access.correct && register.status === "SUBMITTED" && <td className="py-2 text-right"><Button variant="secondary" aria-label={`Correct ${e.student.name}`} onClick={() => { clear(); setCorrecting(e); }}>Correct</Button></td>}
                </tr>
              );
            })}
            {shown.length === 0 && <tr><td colSpan={5} className="py-2 text-foreground/70">No student matches.</td></tr>}
          </tbody>
        </table>
      </Section>

      {editable && (
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" disabled={busy !== null || changed.length === 0} onClick={save}>{busy === "save" ? "Saving…" : `Save marks${changed.length ? ` (${changed.length})` : ""}`}</Button>
          {access.submit && <Button disabled={busy !== null} onClick={() => { clear(); setReviewing(true); }}>Review and submit</Button>}
        </div>
      )}

      {reviewing && editable && (
        <Section title="Review before submitting" description="Check the figures. A submitted register can then only be changed by a recorded correction.">
          <div className="flex flex-col gap-3" role="region" aria-label="Review">
            <ul aria-label="Review totals" className="flex flex-wrap gap-2 text-sm">
              {tally.map((t) => <li key={t.s.id}><Badge tone={countsTone(t.s.countsAs)}>{t.s.name}: {t.n}</Badge></li>)}
              <li><Badge tone={unmarked.length ? "warn" : "neutral"}>Not marked: {unmarked.length}</Badge></li>
            </ul>
            {unmarked.length > 0 && (
              <div className="flex flex-col gap-2">
                <Alert tone="warn">{unmarked.length} student(s) have not been marked: {unmarked.slice(0, 8).map((e) => e.student.name).join(", ")}{unmarked.length > 8 ? "…" : ""}. They will stay recorded as not marked, not as absent.</Alert>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmIncomplete} onChange={(e) => setConfirmIncomplete(e.target.checked)} /> Submit with {unmarked.length} student(s) not marked</label>
              </div>
            )}
            <div className="flex gap-3">
              <Button disabled={busy !== null || (unmarked.length > 0 && !confirmIncomplete)} onClick={submit}>{busy === "submit" ? "Submitting…" : "Submit register"}</Button>
              <Button variant="secondary" onClick={() => setReviewing(false)}>Keep editing</Button>
            </div>
          </div>
        </Section>
      )}

      {correcting && <CorrectionForm schoolId={schoolId} registerId={register.id} entry={correcting} statuses={active} onDone={() => setCorrecting(null)} />}

      {register.status === "SUBMITTED" && access.reopen && (
        <Section title="Reopen" description="Reopening lets the register be edited again. It is recorded with your reason.">
          {reopening ? <ReopenForm base={base} onDone={() => setReopening(false)} /> : <Button variant="secondary" onClick={() => setReopening(true)}>Reopen register</Button>}
        </Section>
      )}

      {access.correct && (
        <Section title="Corrections" description="Every change made after submission, with the reason.">
          {corrections.length === 0 ? <p className="text-sm text-foreground/70">No corrections.</p> : (
            <ol aria-label="Corrections" className="flex flex-col divide-y divide-foreground/10">
              {corrections.map((c) => (
                <li key={c.id} className="py-2 text-sm first:pt-0 last:pb-0">
                  <p>{c.student}: {c.previous ?? "Not marked"} → {c.next ?? "Not marked"}</p>
                  <p className="text-foreground/70">{c.reason} · {c.correctedBy ?? "—"} · <Moment value={c.correctedAt} /></p>
                </li>
              ))}
            </ol>
          )}
        </Section>
      )}
    </div>
  );
}

function CorrectionForm({ schoolId, registerId, entry, statuses, onDone }: { schoolId: string; registerId: string; entry: RegisterEntry; statuses: AttendanceStatusDef[]; onDone: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [statusId, setStatusId] = useState("");
  const [remark, setRemark] = useState(entry.remark ?? "");
  const [reason, setReason] = useState("");
  return (
    <Section title={`Correct ${entry.student.name}`} description={`Recorded as ${entry.status?.name ?? "not marked"}. The earlier value stays in the correction history.`}>
      <form noValidate aria-label="Correct attendance" className="flex flex-col gap-3" onSubmit={async (e) => {
        e.preventDefault();
        const r = await run("correct", `/schools/${schoolId}/attendance/registers/${registerId}/corrections`, { json: { enrollmentId: entry.enrollmentId, statusId, remark: remark || null, reason } });
        if (r.ok) onDone();
      }}>
        {error && <Alert tone="error">{error}</Alert>}
        <SelectField id="corr-status" label="New status" value={statusId} onChange={(e) => setStatusId(e.target.value)} error={fields.statusId} options={Object.fromEntries(statuses.map((s) => [s.id, s.name]))} />
        <TextField id="corr-remark" label="Remark" value={remark} onChange={(e) => setRemark(e.target.value)} error={fields.remark} />
        <TextAreaField id="corr-reason" label="Reason for the correction" value={reason} onChange={(e) => setReason(e.target.value)} error={fields.reason} />
        <div className="flex gap-3"><Button type="submit" disabled={busy !== null || !statusId || reason.trim().length < 5}>{busy ? "Saving…" : "Save correction"}</Button><Button type="button" variant="secondary" onClick={onDone}>Cancel</Button></div>
      </form>
    </Section>
  );
}

function ReopenForm({ base, onDone }: { base: string; onDone: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [reason, setReason] = useState("");
  return (
    <form noValidate aria-label="Reopen register" className="flex flex-col gap-3" onSubmit={async (e) => { e.preventDefault(); const r = await run("reopen", `${base}/reopen`, { json: { reason } }); if (r.ok) onDone(); }}>
      {error && <Alert tone="error">{error}</Alert>}
      <TextAreaField id="reopen-reason" label="Reason for reopening" value={reason} onChange={(e) => setReason(e.target.value)} error={fields.reason} />
      <div className="flex gap-3"><Button type="submit" disabled={busy !== null || reason.trim().length < 5}>{busy ? "Reopening…" : "Reopen"}</Button><Button type="button" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}
