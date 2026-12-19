"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { ABSENT_POLICY, EXAM_STATUS, examTone } from "@/lib/labels";
import type { AssessmentCategoryView, ExamView } from "@/lib/types";

/** The components of one examination and the steps that open and close it. Components can change only while it is a draft. */
export function ExamStructure({ schoolId, exam, categories, canManage }: { schoolId: string; exam: ExamView; categories: AssessmentCategoryView[]; canManage: boolean }) {
  const { run, busy, error, fields, problems } = useMutation();
  const base = `/schools/${schoolId}/exams/examinations/${exam.id}`;
  const draft = exam.status === "DRAFT";
  const [name, setName] = useState("");
  const [maxScore, setMaxScore] = useState("");
  const [weight, setWeight] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [subjectIds, setSubjectIds] = useState<string[]>([]);
  const total = exam.components.filter((c) => c.subjects.length === 0).reduce((n, c) => n + Number(c.weight), 0);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const result = await run("add", `${base}/components`, { json: { name, maxScore, weight, categoryId: categoryId || null, subjectIds } });
    if (result.ok) { setName(""); setMaxScore(""); setWeight(""); setSubjectIds([]); }
  }

  return (
    <Section title="Components" description="Each component has a maximum score and a weight. For every subject, the weights of its components must total 100.">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Badge tone={examTone(exam.status)}>{EXAM_STATUS[exam.status]}</Badge>
        <span className="text-sm text-foreground/70">{ABSENT_POLICY[exam.absentPolicy]}</span>
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {problems.length > 0 && <Alert tone="warn"><ul className="list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul></Alert>}
      {draft && exam.problems.length > 0 && <Alert tone="warn"><p className="font-medium">Before this examination can be opened:</p><ul className="list-disc pl-5">{exam.problems.map((p) => <li key={p}>{p}</li>)}</ul></Alert>}
      {exam.components.length === 0 ? <p className="text-sm text-foreground/70">No components yet.</p> : (
        <table aria-label="Components" className="w-full text-left text-sm">
          <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Component</th><th className="py-2 font-medium">Category</th><th className="py-2 text-right font-medium">Out of</th><th className="py-2 text-right font-medium">Weight %</th><th className="py-2 pl-4 font-medium">Applies to</th>{draft && canManage && <th />}</tr></thead>
          <tbody className="divide-y divide-foreground/10">
            {exam.components.map((c) => (
              <tr key={c.id}>
                <td className="py-2">{c.name}</td><td className="py-2">{c.category?.name ?? "—"}</td>
                <td className="py-2 text-right">{c.maxScore}</td><td className="py-2 text-right">{c.weight}</td>
                <td className="py-2 pl-4">{c.subjects.length ? c.subjects.map((s) => s.name).join(", ") : "All subjects"}</td>
                {draft && canManage && <td className="py-2 text-right"><Button variant="secondary" disabled={busy !== null} onClick={() => run("remove", `${base}/components/${c.id}`, { method: "DELETE" })}>Remove {c.name}</Button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-2 text-sm text-foreground/70">Weights shared by every subject total {total.toFixed(2)}.</p>
      {draft && canManage && (
        <form noValidate aria-label="Add component" className="mt-4 grid gap-3 sm:grid-cols-4" onSubmit={add}>
          <TextField id="comp-name" label="Component name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
          <TextField id="comp-max" label="Maximum score" inputMode="decimal" value={maxScore} onChange={(e) => setMaxScore(e.target.value)} error={fields.maxScore} />
          <TextField id="comp-weight" label="Weight (%)" inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} error={fields.weight} />
          <SelectField id="comp-category" label="Category (optional)" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} options={Object.fromEntries(categories.filter((c) => c.active).map((c) => [c.id, c.name]))} />
          {exam.subjects.length > 0 && (
            <fieldset className="sm:col-span-4"><legend className="text-sm font-medium">Only for these subjects (none chosen means all)</legend>
              <div className="flex flex-wrap gap-x-4">{exam.subjects.map((s) => <label key={s.id} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={subjectIds.includes(s.id)} onChange={() => setSubjectIds((l) => (l.includes(s.id) ? l.filter((x) => x !== s.id) : [...l, s.id]))} />{s.name}</label>)}</div>
            </fieldset>
          )}
          <div className="sm:col-span-4"><Button type="submit" disabled={busy !== null || !name.trim() || !maxScore || !weight}>{busy === "add" ? "Adding…" : "Add component"}</Button></div>
        </form>
      )}
      {canManage && (
        <div className="mt-4 flex flex-wrap gap-2">
          {draft && <Button disabled={busy !== null} onClick={() => run("activate", `${base}/activate`, { json: {} })}>{busy === "activate" ? "Opening…" : "Open for scores"}</Button>}
          {exam.status === "ACTIVE" && <Button variant="secondary" disabled={busy !== null} onClick={() => run("close", `${base}/close`, { json: {} })}>Close examination</Button>}
          {exam.status === "CLOSED" && <Button variant="secondary" disabled={busy !== null} onClick={() => run("reopen", `${base}/activate`, { json: {} })}>Reopen for scores</Button>}
        </div>
      )}
    </Section>
  );
}
