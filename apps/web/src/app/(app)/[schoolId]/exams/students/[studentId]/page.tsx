import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { RESULT_STATUS, resultTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { ExamHistoryItem, ExamOverall } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Examination results · School Management" };

export default function StudentResultsPage(props: PageProps<"/[schoolId]/exams/students/[studentId]">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; studentId: string }> }) {
  const { schoolId, studentId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.exams.history.read")) return <Alert tone="warn">You do not have access to examination results.</Alert>;
  const history = await serverGet<{ items: ExamHistoryItem[]; overall: ExamOverall[] }>(`/schools/${schoolId}/exams/students/${studentId}`);
  if (history.status === "unauthenticated") redirect("/login?reason=expired");
  if (history.status !== "ok") notFound();
  const { items, overall } = history.data;
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm"><Link className="underline" href={`/${schoolId}/students/${studentId}`}>← Student</Link></p>
      <h1 className="text-2xl font-semibold">Examination results</h1>
      <p className="-mt-3 text-sm text-foreground/70">Each result is shown in the class and year the student was in. Only finalized results are final.</p>
      {overall.length > 0 && (
        <Section title="Overall by examination" description="The mean of the subject totals, shown only when every subject has a total.">
          <table aria-label="Overall results" className="w-full text-left text-sm">
            <thead><tr className="border-b border-foreground/15"><th className="py-2 font-medium">Examination</th><th className="py-2 font-medium">Class</th><th className="py-2 text-right font-medium">Overall</th><th className="py-2 pl-4 font-medium">Grade</th><th className="py-2 pl-4 font-medium">Status</th></tr></thead>
            <tbody className="divide-y divide-foreground/10">{overall.map((o) => (
              <tr key={o.examinationId}><td className="py-2">{o.examination} <span className="text-foreground/60">({o.academicYear})</span></td><td className="py-2">{o.unit}</td>
                <td className="py-2 text-right">{o.total ?? "—"}</td><td className="py-2 pl-4">{o.grade ? `${o.grade}${o.gradeDescription ? ` · ${o.gradeDescription}` : ""}` : o.gradingBasis === "UNKNOWN" ? "Not available" : "—"}
                  <span className="block text-xs text-foreground/60">{o.gradingBasis === "CURRENT" ? (o.grade ? `Draft: graded with the current version${o.gradingVersion ? ` (v${o.gradingVersion})` : ""}` : "") : o.gradingBasis === "UNKNOWN" ? "Its subject results were graded with different versions" : `Graded with version ${o.gradingVersion ?? "?"}, kept as finalized${o.correctionCount ? `; corrected ${o.correctionCount} time(s)` : ""}`}</span></td>
                <td className="py-2 pl-4">{o.complete ? <Badge tone={resultTone(o.status)}>{RESULT_STATUS[o.status]}</Badge> : <Badge tone="warn">Incomplete: {o.missingSubjects} subject(s) without a total</Badge>}</td></tr>
            ))}</tbody>
          </table>
        </Section>
      )}
      {items.length === 0 ? <p className="text-sm text-foreground/70">No results to show.</p> : items.map((r) => (
        <Section key={r.id} title={`${r.subject.name} · ${r.examination.name}`} description={`${r.academicYear?.name ?? ""}${r.academicPeriod ? ` · ${r.academicPeriod.name}` : ""} · Class: ${r.unit.name}`}>
          <div className="mb-2 flex flex-wrap items-center gap-3"><Badge tone={resultTone(r.status)}>{RESULT_STATUS[r.status]}</Badge>{r.stale && <Badge tone="warn">Out of date</Badge>}
            <span className="text-sm">{r.total ? `Total ${r.total} · Grade ${r.grade}${r.gradeDescription ? ` (${r.gradeDescription})` : ""}${r.gradePoints ? ` · ${r.gradePoints} points` : ""}` : "No total: this result is incomplete"}</span></div>
          {r.remark && <p className="text-sm">{r.remark}</p>}
          {r.reasons.length > 0 && <ul className="list-disc pl-5 text-sm">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
          <table aria-label={`${r.subject.name} components`} className="mt-2 w-full text-left text-sm">
            <thead><tr className="border-b border-foreground/15"><th className="py-1 font-medium">Component</th><th className="py-1 text-right font-medium">Score</th><th className="py-1 text-right font-medium">Out of</th><th className="py-1 text-right font-medium">Weight %</th><th className="py-1 pl-4 font-medium">Counted as</th></tr></thead>
            <tbody className="divide-y divide-foreground/10">{r.components.map((c) => <tr key={c.name}><td className="py-1">{c.name}</td><td className="py-1 text-right">{c.state === "ENTERED" ? c.score : c.state === "ABSENT" ? "Absent" : c.state === "EXEMPT" ? "Exempt" : "Not entered"}</td><td className="py-1 text-right">{c.maxScore}</td><td className="py-1 text-right">{c.weight}</td><td className="py-1 pl-4">{c.treatment.toLowerCase()}</td></tr>)}</tbody>
          </table>
          {r.finalizedAt && <p className="mt-2 text-xs text-foreground/70">Finalized by {r.finalizedBy ?? "—"} on <Moment value={r.finalizedAt} />{r.approvedBy ? ` · approved by ${r.approvedBy}` : ""}.</p>}
          {r.corrections.length > 0 && (
            <div className="mt-2"><h3 className="text-sm font-medium">Corrections ({r.correctionCount})</h3>
              <ul className="list-disc pl-5 text-sm">{r.corrections.map((c, i) => <li key={i}>{c.component}: {c.previous} → {c.next} (total {c.previousTotal} {c.previousGrade} → {c.newTotal} {c.newGrade}) by {c.correctedBy ?? "—"} on <Moment value={c.correctedAt} />: {c.reason}</li>)}</ul></div>
          )}
          {r.corrections.length === 0 && r.correctionCount > 0 && <p className="mt-2 text-xs text-foreground/70">This result was corrected {r.correctionCount} time(s).</p>}
        </Section>
      ))}
    </div>
  );
}
