import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ProgressionWizard } from "@/components/students/progression-wizard";
import { Alert, Section } from "@/components/ui/section";
import { YEAR_STATUS } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { ProgressionBatchSummary, ProgressionPreview, Structure } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Progression · School Management" };

export default function ProgressionPage(props: PageProps<"/[schoolId]/progression">) {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const one = (key: string) => (typeof raw[key] === "string" && raw[key] !== "" ? (raw[key] as string) : undefined);
  const [structure, can] = await Promise.all([serverGet<Structure>(`/schools/${schoolId}/structure`), schoolPermissions(schoolId)]);
  if (structure.status === "unauthenticated") redirect("/login?reason=expired");
  if (structure.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s progression.</Alert>;
  if (structure.status !== "ok") notFound();
  const { years, units } = structure.data;
  const sourceYearId = one("from");
  const sourceUnitId = one("class");
  const targetYearId = one("to");

  const [preview, batches] = await Promise.all([
    sourceYearId && can.has("school.progression.manage")
      ? serverGet<ProgressionPreview>(`/schools/${schoolId}/progression/preview?${new URLSearchParams({ sourceYearId, ...(sourceUnitId && { sourceUnitId }), ...(targetYearId && { targetYearId }) })}`)
      : null,
    can.has("school.enrollments.read") ? serverGet<ProgressionBatchSummary[]>(`/schools/${schoolId}/progression-batches`) : null,
  ]);
  const select = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Progression</h1>
        <p className="mt-1 text-sm text-foreground/70">Move a class forward at the end of a year: promote, repeat, transfer, withdraw or graduate each student, then confirm the whole operation at once.</p>
      </div>
      {can.has("school.progression.manage") ? (
        <>
          <form method="get" aria-label="Choose class" className="flex flex-wrap items-end gap-3 rounded-lg border border-foreground/15 p-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="progress-from" className="text-sm font-medium">From academic year</label>
              <select id="progress-from" name="from" defaultValue={sourceYearId ?? ""} className={select} required>
                <option value="">Choose…</option>
                {years.map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="progress-class" className="text-sm font-medium">Class</label>
              <select id="progress-class" name="class" defaultValue={sourceUnitId ?? ""} className={select}>
                <option value="">All classes</option>
                {units.filter((u) => u.status === "ACTIVE").map((u) => <option key={u.id} value={u.id}>{u.name}{u.academicYearId ? ` (${years.find((y) => y.id === u.academicYearId)?.name ?? ""})` : ""}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="progress-to" className="text-sm font-medium">Into academic year</label>
              <select id="progress-to" name="to" defaultValue={targetYearId ?? ""} className={select}>
                <option value="">Not moving on (leaving only)</option>
                {years.filter((y) => y.status !== "COMPLETED" && y.status !== "ARCHIVED").map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}
              </select>
            </div>
            <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Show students</button>
          </form>
          {preview?.status === "ok" && <ProgressionWizard key={`${sourceYearId}-${sourceUnitId}-${targetYearId}`} schoolId={schoolId} preview={preview.data} sourceUnitId={sourceUnitId} />}
          {preview && preview.status !== "ok" && <Alert tone="error">That selection could not be loaded.</Alert>}
        </>
      ) : (
        <Alert tone="info">You can review earlier progression below but not run one.</Alert>
      )}
      {batches?.status === "ok" && (
        <Section title="Earlier progressions" description="Who ran each one, and when.">
          {batches.data.length === 0 ? (
            <p className="text-sm text-foreground/70">None yet.</p>
          ) : (
            <ul aria-label="Earlier progressions" className="divide-y divide-foreground/10 text-sm">
              {batches.data.map((b) => (
                <li key={b.id} className="py-2 first:pt-0 last:pb-0">
                  {b.studentCount} student(s) from {b.sourceYear.name}{b.sourceUnit && `, ${b.sourceUnit.name}`}{b.targetYear && ` to ${b.targetYear.name}`}
                  <span className="block text-foreground/70">{b.performedBy ?? "Unknown"} · <Moment value={b.performedAt} />{b.note && ` · ${b.note}`}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
    </div>
  );
}
