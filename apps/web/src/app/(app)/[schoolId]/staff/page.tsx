import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/section";
import { dateOnly, STAFF_STATUS, STAFF_TYPE, staffTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { StaffDepartments, StaffPage } from "@/lib/types";

export const metadata = { title: "Staff · School Management" };

const FILTERS = ["search", "type", "status", "departmentId", "designationId", "account", "scope", "sort"] as const;

export default function StaffDirectoryPage(props: PageProps<"/[schoolId]/staff">) {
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
  const [list, groups, can] = await Promise.all([
    serverGet<StaffPage>(`/schools/${schoolId}/staff?${new URLSearchParams([...query, ["page", page]])}`),
    serverGet<StaffDepartments>(`/schools/${schoolId}/staff-departments`),
    schoolPermissions(schoolId),
  ]);
  if (list.status === "unauthenticated") redirect("/login?reason=expired");
  if (list.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s staff.</Alert>;
  if (list.status !== "ok") notFound();
  const { items, total, pageSize } = list.data;
  const current = Number(page);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const departments = groups.status === "ok" ? groups.data.departments : [];
  const designations = groups.status === "ok" ? groups.data.designations : [];
  const link = (p: number) => `/schools/${schoolId}/staff?${new URLSearchParams([...query, ["page", String(p)]])}`;
  const filtered = FILTERS.some((k) => query.has(k) && k !== "sort");

  const select = "h-10 rounded-md border border-foreground/25 bg-transparent px-3 text-sm";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Staff</h1>
          <p className="mt-1 text-sm text-foreground/70">Everyone who works at the school, teaching or not. A staff record does not need a login account.</p>
        </div>
        <div className="flex gap-2">
          {can.has("school.staff.reports.read") && (
            <a className="inline-flex h-10 items-center rounded-md border border-foreground/20 px-4 text-sm font-medium hover:bg-foreground/5" href={`/api/schools/${schoolId}/staff/export?${query}`}>
              Export CSV
            </a>
          )}
          {can.has("school.staff.manage") && (
            <Link className="inline-flex h-10 items-center rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90" href={`/${schoolId}/staff/new`}>
              Add staff member
            </Link>
          )}
        </div>
      </div>

      <form method="get" aria-label="Filter staff" className="flex flex-wrap items-end gap-3 rounded-lg border border-foreground/15 p-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-search" className="text-sm font-medium">Search</label>
          <input id="filter-search" name="search" defaultValue={query.get("search") ?? ""} placeholder="Name, number, email, phone" className={`${select} w-56`} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-type" className="text-sm font-medium">Category</label>
          <select id="filter-type" name="type" defaultValue={query.get("type") ?? ""} className={select}>
            <option value="">All</option>
            {Object.entries(STAFF_TYPE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-status" className="text-sm font-medium">Status</label>
          <select id="filter-status" name="status" defaultValue={query.get("status") ?? ""} className={select}>
            <option value="">Current staff</option>
            {Object.entries(STAFF_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-department" className="text-sm font-medium">Department</label>
          <select id="filter-department" name="departmentId" defaultValue={query.get("departmentId") ?? ""} className={select}>
            <option value="">All</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-designation" className="text-sm font-medium">Designation</label>
          <select id="filter-designation" name="designationId" defaultValue={query.get("designationId") ?? ""} className={select}>
            <option value="">All</option>
            {designations.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-sort" className="text-sm font-medium">Sort by</label>
          <select id="filter-sort" name="sort" defaultValue={query.get("sort") ?? "name"} className={select}>
            <option value="name">Name</option>
            <option value="number">Staff number</option>
            <option value="joined">Date joined</option>
          </select>
        </div>
        <button type="submit" className="h-10 rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">Apply filters</button>
        {filtered && <Link className="pb-2 text-sm underline" href={`/${schoolId}/staff`}>Clear filters</Link>}
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-foreground/70">{filtered ? "No staff match these filters." : "No staff yet."}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-foreground/15">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Staff directory</caption>
            <thead className="border-b border-foreground/10 text-foreground/70">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Name</th>
                <th scope="col" className="px-3 py-2 font-medium">Number</th>
                <th scope="col" className="px-3 py-2 font-medium">Category</th>
                <th scope="col" className="px-3 py-2 font-medium">Designation</th>
                <th scope="col" className="px-3 py-2 font-medium">Departments</th>
                <th scope="col" className="px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/10">
              {items.map((s) => (
                <tr key={s.id}>
                  <td className="px-3 py-2"><Link className="font-medium underline" href={`/${schoolId}/staff/${s.id}`}>{s.name}</Link>{s.dateJoined && <span className="block text-xs text-foreground/60">Joined {dateOnly(s.dateJoined)}</span>}</td>
                  <td className="px-3 py-2">{s.staffNumber ?? "—"}</td>
                  <td className="px-3 py-2">{STAFF_TYPE[s.staffType]}</td>
                  <td className="px-3 py-2">{s.designation?.name ?? "—"}</td>
                  <td className="px-3 py-2">{s.departments.map((d) => d.name).join(", ") || "—"}</td>
                  <td className="px-3 py-2"><Badge tone={staffTone(s.status)}>{STAFF_STATUS[s.status]}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p>{total === 0 ? "0 staff" : `Showing ${(current - 1) * pageSize + 1}–${Math.min(current * pageSize, total)} of ${total}`}</p>
        <div className="flex items-center gap-3">
          {current > 1 ? <Link className="underline" href={link(current - 1)}>Previous page</Link> : <span className="text-foreground/40">Previous page</span>}
          <span>Page {current} of {pages}</span>
          {current < pages ? <Link className="underline" href={link(current + 1)}>Next page</Link> : <span className="text-foreground/40">Next page</span>}
        </div>
      </nav>
    </div>
  );
}
