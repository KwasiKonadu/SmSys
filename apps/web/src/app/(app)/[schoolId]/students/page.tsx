import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/section";
import { dateOnly, GENDERS, STUDENT_STATUS, studentTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { Structure, StudentPage } from "@/lib/types";

export const metadata = { title: "Students · School Management" };

const FILTERS = ["search", "status", "enrolled", "academicYearId", "unitId", "gender", "scope", "sort"] as const;

export default function StudentDirectoryPage(props: PageProps<"/[schoolId]/students">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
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
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const years = structure.status === "ok" ? structure.data.years : [];
  const units = structure.status === "ok" ? structure.data.units.filter((u) => u.status === "ACTIVE") : [];
  const yearName = (id: string | null) => years.find((y) => y.id === id)?.name;
  const link = (p: number) => `/schools/${schoolId}/students?${new URLSearchParams([...query, ["page", String(p)]])}`;
  const filtered = FILTERS.some((k) => query.has(k) && k !== "sort");

  const select = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Students</h1>
          <p className="mt-1 text-sm text-foreground/70">Every student the school has registered. A student record stays when they move on; class placement is per academic year.</p>
        </div>
        <div className="flex gap-2">
          {can.has("school.students.reports.read") && (
            <a className="inline-flex h-10 items-center rounded-md border border-foreground/20 px-4 text-sm font-medium hover:bg-foreground/5" href={`/api/schools/${schoolId}/students/export?${query}`}>
              Export CSV
            </a>
          )}
          {can.has("school.students.manage") && (
            <Link className="inline-flex h-10 items-center rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90" href={`/${schoolId}/students/new`}>
              Register student
            </Link>
          )}
        </div>
      </div>

      <form method="get" aria-label="Filter students" className="flex flex-wrap items-end gap-3 rounded-lg border border-foreground/15 p-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-search" className="text-sm font-medium">Search</label>
          <input id="filter-search" name="search" defaultValue={query.get("search") ?? ""} placeholder="Name, number, email, phone" className={`${select} w-56`} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-status" className="text-sm font-medium">Status</label>
          <select id="filter-status" name="status" defaultValue={query.get("status") ?? ""} className={select}>
            <option value="">Current students</option>
            {Object.entries(STUDENT_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-year" className="text-sm font-medium">Academic year</label>
          <select id="filter-year" name="academicYearId" defaultValue={query.get("academicYearId") ?? ""} className={select}>
            <option value="">Any</option>
            {years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-unit" className="text-sm font-medium">Class</label>
          <select id="filter-unit" name="unitId" defaultValue={query.get("unitId") ?? ""} className={select}>
            <option value="">Any</option>
            {units.map((u) => <option key={u.id} value={u.id}>{u.name}{u.academicYearId ? ` (${yearName(u.academicYearId) ?? ""})` : ""}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-enrolled" className="text-sm font-medium">Enrolment</label>
          <select id="filter-enrolled" name="enrolled" defaultValue={query.get("enrolled") ?? ""} className={select}>
            <option value="">Any</option>
            <option value="yes">Enrolled</option>
            <option value="no">Not enrolled</option>
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-gender" className="text-sm font-medium">Gender</label>
          <select id="filter-gender" name="gender" defaultValue={query.get("gender") ?? ""} className={select}>
            <option value="">Any</option>
            {Object.entries(GENDERS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-sort" className="text-sm font-medium">Sort by</label>
          <select id="filter-sort" name="sort" defaultValue={query.get("sort") ?? "name"} className={select}>
            <option value="name">Name</option>
            <option value="number">Admission number</option>
            <option value="registered">Registration date</option>
          </select>
        </div>
        <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Apply filters</button>
        {filtered && <Link className="pb-2 text-sm underline" href={`/${schoolId}/students`}>Clear filters</Link>}
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-foreground/70">{filtered ? "No students match these filters." : "No students yet."}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-foreground/15">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Student directory</caption>
            <thead className="border-b border-foreground/10 text-foreground/70">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Name</th>
                <th scope="col" className="px-3 py-2 font-medium">Admission no.</th>
                <th scope="col" className="px-3 py-2 font-medium">Class</th>
                <th scope="col" className="px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/10">
              {items.map((s) => (
                <tr key={s.id}>
                  <td className="px-3 py-2"><Link className="font-medium underline" href={`/${schoolId}/students/${s.id}`}>{s.name}</Link>{s.registeredOn && <span className="block text-xs text-foreground/60">Registered {dateOnly(s.registeredOn)}</span>}</td>
                  <td className="px-3 py-2">{s.admissionNumber ?? "—"}</td>
                  <td className="px-3 py-2">{s.enrollments.map((e) => `${e.unit.name} (${e.academicYear.name})`).join(", ") || "Not enrolled"}</td>
                  <td className="px-3 py-2"><Badge tone={studentTone(s.status)}>{STUDENT_STATUS[s.status]}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p>{total === 0 ? "0 students" : `Showing ${(current - 1) * pageSize + 1}–${Math.min(current * pageSize, total)} of ${total}`}</p>
        <div className="flex items-center gap-3">
          {current > 1 ? <Link className="underline" href={link(current - 1)}>Previous page</Link> : <span className="text-foreground/40">Previous page</span>}
          <span>Page {current} of {pages}</span>
          {current < pages ? <Link className="underline" href={link(current + 1)}>Next page</Link> : <span className="text-foreground/40">Next page</span>}
        </div>
      </nav>
    </div>
  );
}
