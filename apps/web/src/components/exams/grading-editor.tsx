"use client";

import { Pencil, Plus, X } from "lucide-react";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { PanelFooter, SidePanel } from "@/components/ui/side-panel";
import { TextField } from "@/components/ui/text-field";
import { SelectField } from "@/components/ui/fields";
import { ABSENT_POLICY } from "@/lib/labels";
import type { AbsentPolicy, ExamTypeView, GradeBandView, GradingSystemView } from "@/lib/types";

interface BandDraft { label: string; description: string; minScore: string; gradePoints: string; remark: string }
const blank = (): BandDraft => ({ label: "", description: "", minScore: "", gradePoints: "", remark: "" });
const fromBand = (b: GradeBandView): BandDraft => ({ label: b.label, description: b.description ?? "", minScore: b.minScore, gradePoints: b.gradePoints ?? "", remark: b.remark ?? "" });
const toJson = (b: BandDraft) => ({ label: b.label, minScore: b.minScore, ...(b.description ? { description: b.description } : {}), ...(b.gradePoints ? { gradePoints: b.gradePoints } : {}), ...(b.remark ? { remark: b.remark } : {}) });

/** "75.00" is read as "75", "74.50" as "74.5". */
const plain = (score: string) => (score.trim() !== "" && Number.isFinite(Number(score)) ? String(Number(score)) : score);

/** A band runs from where it starts to just under the next one up; the highest runs to 100. */
function covers(bands: { minScore: string }[], start: string) {
  if (start.trim() === "" || !Number.isFinite(Number(start))) return "—";
  const above = bands.map((b) => Number(b.minScore)).filter((n) => n > Number(start));
  return `${plain(start)} to ${above.length ? Number((Math.min(...above) - 0.01).toFixed(2)) : 100}`;
}

const HEADINGS = ["Grade", "Starts at", "Covers", "Description"];

function BandsEditor({ bands, onChange }: { bands: BandDraft[]; onChange: (b: BandDraft[]) => void }) {
  const set = (i: number, patch: Partial<BandDraft>) => onChange(bands.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const input = "h-9 w-full px-2 text-sm";
  return (
    <div className="flex flex-col gap-2">
      <table aria-label="Grade bands" className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-navy-200">
            {HEADINGS.map((h) => <th key={h} className="py-2 pr-2 font-medium">{h}</th>)}
            <th className="py-2"><span className="sr-only">Remove</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {bands.map((b, i) => (
            <tr key={i}>
              <td className="w-20 py-2 pr-2"><input id={`band-label-${i}`} aria-label={`Grade of band ${i + 1}`} className={input} value={b.label} onChange={(e) => set(i, { label: e.target.value.toUpperCase() })} /></td>
              <td className="w-24 py-2 pr-2"><input id={`band-min-${i}`} aria-label={`Band ${i + 1} starts at`} inputMode="decimal" className={input} value={b.minScore} onChange={(e) => set(i, { minScore: e.target.value })} /></td>
              <td className="w-32 py-2 pr-2 whitespace-nowrap text-muted-foreground">{covers(bands, b.minScore)}</td>
              <td className="py-2 pr-2"><input id={`band-desc-${i}`} aria-label={`Description of band ${i + 1}`} className={input} value={b.description} onChange={(e) => set(i, { description: e.target.value })} /></td>
              <td className="py-2 text-right"><Button type="button" variant="secondary" className="h-8 px-2" aria-label={`Remove band ${i + 1}`} onClick={() => onChange(bands.filter((_, j) => j !== i))}><X aria-hidden className="h-4 w-4" /></Button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div><Button type="button" variant="secondary" onClick={() => onChange([...bands, blank()])}>Add band</Button></div>
    </div>
  );
}

/** The school has one set of grades. Saving new bands keeps the old version for the results that used it. */
function GradesForm({ schoolId, system, done }: { schoolId: string; system: GradingSystemView | undefined; done: () => void }) {
  const { run, busy, error, problems, fields } = useMutation();
  const [bands, setBands] = useState<BandDraft[]>(() => system?.current?.bands.map((b) => ({ ...fromBand(b), minScore: plain(b.minScore) })) ?? [{ ...blank(), minScore: "0" }]);
  return (
    <form
      noValidate
      aria-label="Grades"
      className="flex flex-1 flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const base = `/schools/${schoolId}/exams/grading-systems`;
        const r = system
          ? await run("grades", `${base}/${system.id}/versions`, { json: { bands: bands.map(toJson), note: null } })
          : await run("grades", base, { json: { name: "School grades", description: null, bands: bands.map(toJson) } });
        if (r.ok) done();
      }}
    >
      {error && <Alert tone="error"><p>{error}</p>{Object.keys(fields).length > 0 && <ul className="list-disc pl-5">{Object.entries(fields).map(([k, v]) => <li key={k}>{v}</li>)}</ul>}</Alert>}
      {problems.length > 0 && <Alert tone="warn"><ul className="list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul></Alert>}
      <BandsEditor bands={bands} onChange={setBands} />
      <PanelFooter>
        <Button type="submit" disabled={busy !== null || bands.length === 0}>{busy ? "Saving…" : "Save grades"}</Button>
      </PanelFooter>
    </form>
  );
}

type PartDraft = { name: string; maxScore: string; weight: string };
const part = (): PartDraft => ({ name: "", maxScore: "100", weight: "" });

function ExamTypeForm({ schoolId, type, done }: { schoolId: string; type?: ExamTypeView; done: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState(type?.name ?? "");
  const [policy, setPolicy] = useState<AbsentPolicy>(type?.absentPolicy ?? "INCOMPLETE");
  const [parts, setParts] = useState<PartDraft[]>(() => type?.components.map((c) => ({ name: c.name, maxScore: plain(c.maxScore), weight: plain(c.weight) })) ?? [part()]);
  const set = (i: number, patch: Partial<PartDraft>) => setParts((all) => all.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const total = Number(parts.reduce((sum, p) => sum + (Number(p.weight) || 0), 0).toFixed(2));
  const input = "h-9 w-full px-2 text-sm";
  return (
    <form
      noValidate
      aria-label={type ? `Edit ${type.name}` : "New exam type"}
      className="flex flex-1 flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await run("type", `/schools/${schoolId}/exams/types${type ? `/${type.id}` : ""}`, { method: type ? "PUT" : "POST", json: { name, absentPolicy: policy, components: parts } });
        if (r.ok) done();
      }}
    >
      {error && <Alert tone="error"><p>{error}</p>{Object.keys(fields).length > 0 && <ul className="list-disc pl-5">{Object.entries(fields).map(([k, v]) => <li key={k}>{v}</li>)}</ul>}</Alert>}
      <TextField id="type-name" label="Name" value={name} onChange={(e) => setName(e.target.value)} />
      <table aria-label="Parts" className="w-full text-left text-sm">
        <thead><tr className="border-b border-navy-200"><th className="py-2 pr-2 font-medium">Part</th><th className="py-2 pr-2 font-medium">Marked out of</th><th className="py-2 pr-2 font-medium">Weight %</th><th className="py-2"><span className="sr-only">Remove</span></th></tr></thead>
        <tbody className="divide-y divide-border">
          {parts.map((p, i) => (
            <tr key={i}>
              <td className="py-2 pr-2"><input id={`part-name-${i}`} aria-label={`Name of part ${i + 1}`} className={input} value={p.name} onChange={(e) => set(i, { name: e.target.value })} /></td>
              <td className="w-32 py-2 pr-2"><input id={`part-max-${i}`} aria-label={`Part ${i + 1} marked out of`} inputMode="decimal" className={input} value={p.maxScore} onChange={(e) => set(i, { maxScore: e.target.value })} /></td>
              <td className="w-24 py-2 pr-2"><input id={`part-weight-${i}`} aria-label={`Weight of part ${i + 1}`} inputMode="decimal" className={input} value={p.weight} onChange={(e) => set(i, { weight: e.target.value })} /></td>
              <td className="py-2 text-right"><Button type="button" variant="secondary" className="h-8 px-2" aria-label={`Remove part ${i + 1}`} onClick={() => setParts((all) => all.filter((_, j) => j !== i))}><X aria-hidden className="h-4 w-4" /></Button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center justify-between gap-3">
        <Button type="button" variant="secondary" onClick={() => setParts((all) => [...all, part()])}>Add part</Button>
        <p className={`text-sm ${total === 100 ? "text-muted-foreground" : "text-destructive"}`}>Weights total {total} of 100</p>
      </div>
      <SelectField id="type-policy" label="When a student is absent" value={policy} onChange={(e) => setPolicy(e.target.value as AbsentPolicy)} options={ABSENT_POLICY} />
      <PanelFooter>
        <Button type="submit" disabled={busy !== null || !name.trim() || total !== 100}>{busy ? "Saving…" : "Save exam type"}</Button>
      </PanelFooter>
    </form>
  );
}

/** The school's grades and its exam types. */
export function GradingEditor({ schoolId, systems, types, canGrading }: { schoolId: string; systems: GradingSystemView[]; types: ExamTypeView[]; canGrading: boolean}) {
  const { run, busy, error } = useMutation();
  const base = `/schools/${schoolId}/exams`;
  const grades = systems.find((g) => g.standard);

  return (
    <div className="flex flex-col gap-6">
      {error && <Alert tone="error">{error}</Alert>}
      <Section title="Grades" description="Used by every examination. Each grade starts at its score and runs up to the next one."
        actions={canGrading && (
          <SidePanel title={grades ? "Edit grades" : "Set up grades"} description="Give each grade the lowest score that earns it. The lowest starts at 0." trigger={grades ? <><Pencil aria-hidden className="h-4 w-4" />Edit grades</> : <><Plus aria-hidden className="h-4 w-4" />Set up grades</>}>
            {(close) => <GradesForm schoolId={schoolId} system={grades} done={close} />}
          </SidePanel>
        )}>
        {!grades?.current ? <p className="text-sm text-muted-foreground">No grades yet.</p> : (
          <>
            <Badge tone="info">Version {grades.current.version}</Badge>
            <table aria-label="Grades" className="mt-2 w-full text-left text-sm">
              <thead><tr className="border-b border-navy-200">{HEADINGS.map((h) => <th key={h} className="py-1 font-medium">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-border">{grades.current.bands.map((band, i) => <tr key={band.label}><td className="py-1">{band.label}</td><td className="py-1">{plain(band.minScore)}</td><td className="py-1">{covers(grades.current!.bands, grades.current!.bands[i].minScore)}</td><td className="py-1">{band.description ?? "—"}</td></tr>)}</tbody>
            </table>
          </>
        )}
      </Section>
      <Section title="Exam types" description="The kinds of examination you give, and the parts each is marked in."
        actions={canGrading && (
          <SidePanel title="New exam type" trigger={<><Plus aria-hidden className="h-4 w-4" />New exam type</>}>
            {(close) => <ExamTypeForm schoolId={schoolId} done={close} />}
          </SidePanel>
        )}>
        {types.length === 0 ? <p className="text-sm text-muted-foreground">No exam types yet. Add one, such as “End of term” or “Mock”.</p> : (
          <table aria-label="Exam types" className="w-full text-left text-sm">
            <thead><tr className="border-b border-navy-200"><th className="py-2 font-medium">Type</th><th className="py-2 font-medium">Made up of</th><th className="py-2 font-medium">When absent</th>{canGrading && <th className="py-2 text-right font-medium">Actions</th>}</tr></thead>
            <tbody className="divide-y divide-border">
              {types.map((type) => (
                <tr key={type.id}>
                  <td className="py-2">{type.name}</td>
                  <td className="py-2">{type.components.map((c) => `${c.name} ${plain(c.weight)}% (out of ${plain(c.maxScore)})`).join(", ")}</td>
                  <td className="py-2">{ABSENT_POLICY[type.absentPolicy]}</td>
                  {canGrading && (
                    <td className="py-2">
                      <div className="flex justify-end gap-2">
                        <SidePanel title={`Edit ${type.name}`} description="Examinations already created keep the parts they have." trigger="Edit">
                          {(close) => <ExamTypeForm schoolId={schoolId} type={type} done={close} />}
                        </SidePanel>
                        <Button variant="secondary" aria-label={`Delete ${type.name}`} disabled={busy !== null} onClick={() => run("remove", `${base}/types/${type.id}`, { method: "DELETE" })}>Delete</Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </div>
  );
}
