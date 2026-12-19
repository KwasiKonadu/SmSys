"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import type { AssessmentCategoryView, GradeBandView, GradingSystemView } from "@/lib/types";

interface BandDraft { label: string; description: string; minScore: string; gradePoints: string; remark: string }
const blank = (): BandDraft => ({ label: "", description: "", minScore: "", gradePoints: "", remark: "" });
const fromBand = (b: GradeBandView): BandDraft => ({ label: b.label, description: b.description ?? "", minScore: b.minScore, gradePoints: b.gradePoints ?? "", remark: b.remark ?? "" });
const toJson = (b: BandDraft) => ({ label: b.label, minScore: b.minScore, ...(b.description ? { description: b.description } : {}), ...(b.gradePoints ? { gradePoints: b.gradePoints } : {}), ...(b.remark ? { remark: b.remark } : {}) });

function BandsEditor({ bands, onChange }: { bands: BandDraft[]; onChange: (b: BandDraft[]) => void }) {
  const set = (i: number, patch: Partial<BandDraft>) => onChange(bands.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  return (
    <div className="flex flex-col gap-2">
      {bands.map((b, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-6">
          <TextField id={`band-label-${i}`} label="Grade" value={b.label} onChange={(e) => set(i, { label: e.target.value })} />
          <TextField id={`band-min-${i}`} label="From score" inputMode="decimal" value={b.minScore} onChange={(e) => set(i, { minScore: e.target.value })} />
          <TextField id={`band-desc-${i}`} label="Description" value={b.description} onChange={(e) => set(i, { description: e.target.value })} />
          <TextField id={`band-points-${i}`} label="Grade points" inputMode="decimal" value={b.gradePoints} onChange={(e) => set(i, { gradePoints: e.target.value })} />
          <TextField id={`band-remark-${i}`} label="Remark" value={b.remark} onChange={(e) => set(i, { remark: e.target.value })} />
          <div className="flex items-end"><Button type="button" variant="secondary" onClick={() => onChange(bands.filter((_, j) => j !== i))}>Remove band {i + 1}</Button></div>
        </div>
      ))}
      <div><Button type="button" variant="secondary" onClick={() => onChange([...bands, blank()])}>Add band</Button></div>
    </div>
  );
}

/** Grading systems and assessment categories. A grading system is never edited in place: new bands become a new version. */
export function GradingEditor({ schoolId, systems, categories, canGrading, canManage }: { schoolId: string; systems: GradingSystemView[]; categories: AssessmentCategoryView[]; canGrading: boolean; canManage: boolean }) {
  const { run, busy, error, problems, fields } = useMutation();
  const base = `/schools/${schoolId}/exams`;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [bands, setBands] = useState<BandDraft[]>([{ ...blank(), minScore: "0" }]);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<BandDraft[]>([]);
  const [note, setNote] = useState("");
  const [catName, setCatName] = useState("");

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const r = await run("create", `${base}/grading-systems`, { json: { name, description: description || null, bands: bands.map(toJson) } });
    if (r.ok) { setName(""); setDescription(""); setBands([{ ...blank(), minScore: "0" }]); }
  }
  async function newVersion(e: React.FormEvent, id: string) {
    e.preventDefault();
    const r = await run("version", `${base}/grading-systems/${id}/versions`, { json: { bands: draft.map(toJson), note: note || null } });
    if (r.ok) { setEditing(null); setNote(""); }
  }

  return (
    <div className="flex flex-col gap-6">
      {error && <Alert tone="error"><p>{error}</p>{Object.keys(fields).length > 0 && <ul className="list-disc pl-5">{Object.entries(fields).map(([k, v]) => <li key={k}>{v}</li>)}</ul>}</Alert>}
      {problems.length > 0 && <Alert tone="warn"><ul className="list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul></Alert>}
      <Section title="Grading systems" description="Each band starts at its lower score and runs up to the next band; the top band runs to 100. Results keep the version they were calculated with.">
        {systems.length === 0 ? <p className="text-sm text-foreground/70">No grading systems yet.</p> : systems.map((g) => (
          <div key={g.id} className="mb-5">
            <div className="flex flex-wrap items-center gap-3"><h3 className="font-medium">{g.name}</h3>{g.current && <Badge tone="info">Version {g.current.version}</Badge>}{!g.active && <Badge tone="neutral">Inactive</Badge>}<span className="text-sm text-foreground/70">Used by {g.examinationCount} examination(s)</span></div>
            {g.description && <p className="text-sm text-foreground/70">{g.description}</p>}
            {g.current && (
              <table aria-label={`${g.name} bands`} className="mt-2 w-full text-left text-sm">
                <thead><tr className="border-b border-foreground/15"><th className="py-1 font-medium">Grade</th><th className="py-1 font-medium">Range</th><th className="py-1 font-medium">Description</th><th className="py-1 font-medium">Points</th><th className="py-1 font-medium">Remark</th></tr></thead>
                <tbody className="divide-y divide-foreground/10">{g.current.bands.map((b) => <tr key={b.label}><td className="py-1">{b.label}</td><td className="py-1">{b.minScore} to {b.maxScore}</td><td className="py-1">{b.description ?? "—"}</td><td className="py-1">{b.gradePoints ?? "—"}</td><td className="py-1">{b.remark ?? "—"}</td></tr>)}</tbody>
              </table>
            )}
            {g.versions.length > 1 && <p className="mt-1 text-xs text-foreground/60">Earlier versions kept: {g.versions.slice(1).map((v) => `v${v.version}${v.note ? ` (${v.note})` : ""}`).join(", ")}</p>}
            {canGrading && editing !== g.id && <div className="mt-2"><Button variant="secondary" onClick={() => { setEditing(g.id); setDraft((g.current?.bands ?? []).map(fromBand)); }}>New version of {g.name}</Button></div>}
            {editing === g.id && (
              <form noValidate aria-label={`New version of ${g.name}`} className="mt-3 flex flex-col gap-3" onSubmit={(e) => newVersion(e, g.id)}>
                <BandsEditor bands={draft} onChange={setDraft} />
                <TextField id="version-note" label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
                <div className="flex gap-2"><Button type="submit" disabled={busy !== null}>{busy === "version" ? "Saving…" : "Save as new version"}</Button><Button type="button" variant="secondary" onClick={() => setEditing(null)}>Cancel</Button></div>
              </form>
            )}
          </div>
        ))}
      </Section>
      {canGrading && (
        <Section title="New grading system">
          <form noValidate aria-label="New grading system" className="flex flex-col gap-3" onSubmit={create}>
            <div className="grid gap-3 sm:grid-cols-2"><TextField id="gs-name" label="Name" value={name} onChange={(e) => setName(e.target.value)} /><TextField id="gs-desc" label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
            <BandsEditor bands={bands} onChange={setBands} />
            <div><Button type="submit" disabled={busy !== null || !name.trim() || bands.length === 0}>{busy === "create" ? "Creating…" : "Create grading system"}</Button></div>
          </form>
        </Section>
      )}
      <Section title="Assessment categories" description="Optional labels the school can use to group components, such as continuous assessment.">
        {categories.length === 0 ? <p className="text-sm text-foreground/70">No categories yet.</p> : <ul className="list-disc pl-5 text-sm">{categories.map((c) => <li key={c.id}>{c.name}{c.description ? ` — ${c.description}` : ""}</li>)}</ul>}
        {canManage && (
          <form noValidate aria-label="New category" className="mt-3 flex items-end gap-3" onSubmit={async (e) => { e.preventDefault(); const r = await run("category", `${base}/categories`, { json: { name: catName } }); if (r.ok) setCatName(""); }}>
            <TextField id="cat-name" label="Category name" value={catName} onChange={(e) => setCatName(e.target.value)} />
            <Button type="submit" disabled={busy !== null || !catName.trim()}>Add category</Button>
          </form>
        )}
      </Section>
    </div>
  );
}
