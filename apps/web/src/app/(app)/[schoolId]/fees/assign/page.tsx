import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { BulkAssign } from "@/components/fees/bulk-assign";
import { Alert } from "@/components/ui/section";
import { YEAR_STATUS } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { FeeBulkPreview, Structure } from "@/lib/types";

export const metadata = { title: "Assign fees · School Management" };

export default function AssignFeesPage(props: PageProps<"/[schoolId]/fees/assign">) {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} searchParams={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const one = (key: string) => (typeof raw[key] === "string" && raw[key] !== "" ? (raw[key] as string) : undefined);
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.fees.assignments.manage")) return <Alert tone="warn">You do not have permission to assign fees.</Alert>;
  const structure = await serverGet<Structure>(`/schools/${schoolId}/structure`);
  if (structure.status === "unauthenticated") redirect("/login?reason=expired");
  if (structure.status !== "ok") notFound();
  const yearId = one("year");
  const unitId = one("class");
  const preview = yearId ? await serverGet<FeeBulkPreview>(`/schools/${schoolId}/fees/assignments/preview?${new URLSearchParams({ academicYearId: yearId, ...(unitId && { unitId }) })}`) : null;
  const select = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Assign fees</h1>
        <p className="mt-1 text-sm text-foreground/70">Give the fee that applies to each enrolment&apos;s class. Preview first, choose who to include, then confirm.</p>
      </div>
      <form method="get" aria-label="Choose enrolments" className="flex flex-wrap items-end gap-3 rounded-lg border border-foreground/15 p-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="assign-year" className="text-sm font-medium">Academic year</label>
          <select id="assign-year" name="year" defaultValue={yearId ?? ""} className={select} required>
            <option value="">Choose…</option>
            {structure.data.years.filter((y) => y.status !== "ARCHIVED").map((y) => <option key={y.id} value={y.id}>{y.name} ({YEAR_STATUS[y.status]})</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="assign-class" className="text-sm font-medium">Class</label>
          <select id="assign-class" name="class" defaultValue={unitId ?? ""} className={select}>
            <option value="">All classes</option>
            {structure.data.units.filter((u) => u.status === "ACTIVE").map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
        <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Preview</button>
      </form>
      {preview?.status === "ok" && <BulkAssign key={`${yearId}-${unitId}`} schoolId={schoolId} preview={preview.data} />}
      {preview && preview.status !== "ok" && <Alert tone="error">That selection could not be loaded.</Alert>}
    </div>
  );
}
