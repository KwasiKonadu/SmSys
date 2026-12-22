import { Download, UserPlus } from "lucide-react";
import { ProfileCard } from "@/components/ui/profile-card";
import { MoreFilters, ViewToggle } from "@/components/shell/toolbar-parts";
import { ToolbarControls } from "@/components/shell/toolbar";
import { Pager } from "@/components/ui/pager";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/section";
import { dateOnly, GENDERS, STUDENT_STATUS, studentTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { Structure, StudentPage } from "@/lib/types";
import { ClickableRow } from "@/components/ui/clickable-row";

export const metadata = { title: "Students · School Management" };

const FILTERS = ["search", "status", "enrolled", "academicYearId", "unitId", "gender", "scope", "sort"] as const;

export default function StudentDirectoryPage(props: PageProps<"/[schoolId]/students">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const query = new URLSearchParams();
  for (const key of FILTERS) {
    const value = raw[key];
    if (typeof value === "string" && value.trim() !== "") query.set(key, value.trim());
  }
  const page = typeof raw.page === "string" && /^\d+$/.test(raw.page) ? raw.page : "1";
  const [list, structure, can] = await Promise.all([
    serverGet<StudentPage>(`/schools/${schoolId}/students?${new URLSearchParams([...query, ["page", page]])}`),
    serverGet<Structure>(`/schools/${schoolId}/structure`),
    schoolPermissions(schoolId),
  ]);
  if (list.status === "unauthenticated") redirect("/login?reason=expired");
  if (list.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s students.</Alert>;
  if (list.status !== "ok") notFound();
  const { items, total, pageSize } = list.data;
  const current = Number(page);
  const years = structure.status === "ok" ? structure.data.years : [];
  const units = structure.status === "ok" ? structure.data.units.filter((u) => u.status === "ACTIVE") : [];
  const yearName = (id: string | null) => years.find((y) => y.id === id)?.name;
  const grid = raw.view === "grid";
  const viewHref = (view: "table" | "grid") => `/schools/${schoolId}/students?${new URLSearchParams([...query, ...(view === "grid" ? [["view", "grid"]] : [])])}`;
  const link = (p: number) => `/schools/${schoolId}/students?${new URLSearchParams([...query, ["page", String(p)], ...(grid ? [["view", "grid"]] : [])])}`;
  const filtered = FILTERS.some((k) => query.has(k) && k !== "sort");

  const select = "h-9 px-3 text-sm";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Students</h1>
          <p className="mt-1 text-sm text-muted-foreground">Every student the school has registered. A student record stays when they move on; class placement is per academic year.</p>
        </div>
      </div>

      <form method="get" aria-label="Filter students" className="data-toolbar">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-search" className="text-xs font-medium text-muted-foreground">Search</label>
          <input id="filter-search" name="search" defaultValue={query.get("search") ?? ""} placeholder="Search name or number…" className={`${select} w-56`} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-status" className="text-xs font-medium text-muted-foreground">Status</label>
          <select id="filter-status" name="status" defaultValue={query.get("status") ?? ""} className={select}>
            <option value="">Current students</option>
            {Object.entries(STUDENT_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-year" className="text-xs font-medium text-muted-foreground">Academic year</label>
          <select id="filter-year" name="academicYearId" defaultValue={query.get("academicYearId") ?? ""} className={select}>
            <option value="">All years</option>
            {years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-unit" className="text-xs font-medium text-muted-foreground">Class</label>
          <select id="filter-unit" name="unitId" defaultValue={query.get("unitId") ?? ""} className={select}>
            <option value="">All classes</option>
            {units.map((u) => <option key={u.id} value={u.id}>{u.name}{u.academicYearId ? ` (${yearName(u.academicYearId) ?? ""})` : ""}</option>)}
          </select>
        </div>
        <button type="submit" className="btn btn-outline">Apply filters</button>
        {filtered && <Link className="text-xs link" href={`/${schoolId}/students`}>Clear filters</Link>}
        <MoreFilters active={["enrolled", "gender"].filter((k) => query.has(k)).length}>
          <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-enrolled" className="text-xs font-medium text-muted-foreground">Enrolment</label>
          <select id="filter-enrolled" name="enrolled" defaultValue={query.get("enrolled") ?? ""} className={select}>
            <option value="">Any enrolment</option>
            <option value="yes">Enrolled</option>
            <option value="no">Not enrolled</option>
          </select>
        </div>
          <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-gender" className="text-xs font-medium text-muted-foreground">Gender</label>
          <select id="filter-gender" name="gender" defaultValue={query.get("gender") ?? ""} className={select}>
            <option value="">All genders</option>
            {Object.entries(GENDERS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
          <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-sort" className="text-xs font-medium text-muted-foreground">Sort by</label>
          <select id="filter-sort" name="sort" defaultValue={query.get("sort") ?? "name"} className={select}>
            <option value="name">Sort by name</option>
            <option value="number">Sort by admission number</option>
            <option value="registered">Sort by registration date</option>
          </select>
        </div>
        </MoreFilters>
        <ToolbarControls />
        <ViewToggle grid={grid} href={viewHref} />
        {grid && <input type="hidden" name="view" value="grid" />}
        <div className="toolbar-actions">
          {can.has("school.students.reports.read") && (
          <a className="btn btn-outline w-8 px-0" aria-label="Export CSV" title="Export CSV" href={`/api/schools/${schoolId}/students/export?${query}`}><Download aria-hidden className="h-4 w-4" /></a>
          )}
          {can.has("school.students.manage") && (
          <Link className="btn btn-primary" href={`/${schoolId}/students/new`}>
          <UserPlus aria-hidden className="h-4 w-4" />
          Register student
          </Link>
          )}
        </div>
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filtered ? "No students match these filters." : "No students yet."}</p>
      ) : grid ? (
        <ul aria-label="Student directory" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17.5rem),1fr))] gap-4">
          {items.map((s) => (
            <ProfileCard key={s.id} href={`/${schoolId}/students/${s.id}`} name={s.name} code={s.admissionNumber ?? "No admission number"}
              status={<Badge tone={studentTone(s.status)}>{STUDENT_STATUS[s.status]}</Badge>}
              details={[["Class", s.enrollments.map((e) => e.unit.name).join(", ") || "Not enrolled"], ["Registered", s.registeredOn ? dateOnly(s.registeredOn) : "—"]]} />
          ))}
        </ul>
      ) : (
        <div className="table-card">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Student directory</caption>
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Name</th>
                <th scope="col" className="px-3 py-2 font-medium">Admission no.</th>
                <th scope="col" className="px-3 py-2 font-medium">Class</th>
                <th scope="col" className="px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((s) => (
                <ClickableRow key={s.id} href={`/${schoolId}/students/${s.id}`}>
                  <td className="px-3 py-2"><Link className="font-medium link" href={`/${schoolId}/students/${s.id}`}>{s.name}</Link>{s.registeredOn && <span className="block text-xs text-muted-foreground">Registered {dateOnly(s.registeredOn)}</span>}</td>
                  <td className="px-3 py-2">{s.admissionNumber ?? "—"}</td>
                  <td className="px-3 py-2">{s.enrollments.map((e) => `${e.unit.name} (${e.academicYear.name})`).join(", ") || "Not enrolled"}</td>
                  <td className="px-3 py-2"><Badge tone={studentTone(s.status)}>{STUDENT_STATUS[s.status]}</Badge></td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager page={current} pageSize={pageSize} total={total} href={link} noun="students" />
    </div>
  );
}
