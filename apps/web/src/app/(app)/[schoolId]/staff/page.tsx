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
import { dateOnly, STAFF_STATUS, STAFF_TYPE, staffTone } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import type { StaffDepartments, StaffPage } from "@/lib/types";
import { ClickableRow } from "@/components/ui/clickable-row";

export const metadata = { title: "Staff · School Management" };

const FILTERS = ["search", "type", "status", "departmentId", "designationId", "account", "scope", "sort"] as const;

export default function StaffDirectoryPage(props: PageProps<"/[schoolId]/staff">) {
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
  const departments = groups.status === "ok" ? groups.data.departments : [];
  const designations = groups.status === "ok" ? groups.data.designations : [];
  const grid = raw.view === "grid";
  const viewHref = (view: "table" | "grid") => `/schools/${schoolId}/staff?${new URLSearchParams([...query, ...(view === "grid" ? [["view", "grid"]] : [])])}`;
  const link = (p: number) => `/schools/${schoolId}/staff?${new URLSearchParams([...query, ["page", String(p)], ...(grid ? [["view", "grid"]] : [])])}`;
  const filtered = FILTERS.some((k) => query.has(k) && k !== "sort");

  const select = "h-9 px-3 text-sm";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Staff</h1>
          <p className="mt-1 text-sm text-muted-foreground">Everyone who works at the school, teaching or not. A staff record does not need a login account.</p>
        </div>
      </div>

      <form method="get" aria-label="Filter staff" className="data-toolbar">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-search" className="text-xs font-medium text-muted-foreground">Search</label>
          <input id="filter-search" name="search" defaultValue={query.get("search") ?? ""} placeholder="Search name or number…" className={`${select} w-56`} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-type" className="text-xs font-medium text-muted-foreground">Category</label>
          <select id="filter-type" name="type" defaultValue={query.get("type") ?? ""} className={select}>
            <option value="">All categories</option>
            {Object.entries(STAFF_TYPE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-status" className="text-xs font-medium text-muted-foreground">Status</label>
          <select id="filter-status" name="status" defaultValue={query.get("status") ?? ""} className={select}>
            <option value="">Current staff</option>
            {Object.entries(STAFF_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-department" className="text-xs font-medium text-muted-foreground">Department</label>
          <select id="filter-department" name="departmentId" defaultValue={query.get("departmentId") ?? ""} className={select}>
            <option value="">All departments</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
        <button type="submit" className="btn btn-outline">Apply filters</button>
        {filtered && <Link className="text-xs link" href={`/${schoolId}/staff`}>Clear filters</Link>}
        <MoreFilters active={query.has("designationId") ? 1 : 0}>
          <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-designation" className="text-xs font-medium text-muted-foreground">Designation</label>
          <select id="filter-designation" name="designationId" defaultValue={query.get("designationId") ?? ""} className={select}>
            <option value="">All designations</option>
            {designations.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
          <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-sort" className="text-xs font-medium text-muted-foreground">Sort by</label>
          <select id="filter-sort" name="sort" defaultValue={query.get("sort") ?? "name"} className={select}>
            <option value="name">Sort by name</option>
            <option value="number">Sort by staff number</option>
            <option value="joined">Sort by date joined</option>
          </select>
        </div>
        </MoreFilters>
        <ToolbarControls />
        <ViewToggle grid={grid} href={viewHref} />
        {grid && <input type="hidden" name="view" value="grid" />}
        <div className="toolbar-actions">
          {can.has("school.staff.reports.read") && (
          <a className="btn btn-outline w-8 px-0" aria-label="Export CSV" title="Export CSV" href={`/api/schools/${schoolId}/staff/export?${query}`}><Download aria-hidden className="h-4 w-4" /></a>
          )}
          {can.has("school.staff.manage") && (
          <Link className="btn btn-primary" href={`/${schoolId}/staff/new`}>
          <UserPlus aria-hidden className="h-4 w-4" />
          Add staff member
          </Link>
          )}
        </div>
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filtered ? "No staff match these filters." : "No staff yet."}</p>
      ) : grid ? (
        <ul aria-label="Staff directory" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17.5rem),1fr))] gap-4">
          {items.map((s) => (
            <ProfileCard key={s.id} href={`/${schoolId}/staff/${s.id}`} name={s.name} code={s.staffNumber ?? "No staff number"}
              status={<Badge tone={staffTone(s.status)}>{STAFF_STATUS[s.status]}</Badge>}
              details={[["Category", STAFF_TYPE[s.staffType]], ["Designation", s.designation?.name ?? "—"]]} />
          ))}
        </ul>
      ) : (
        <div className="table-card">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Staff directory</caption>
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Name</th>
                <th scope="col" className="px-3 py-2 font-medium">Number</th>
                <th scope="col" className="px-3 py-2 font-medium">Category</th>
                <th scope="col" className="px-3 py-2 font-medium">Designation</th>
                <th scope="col" className="px-3 py-2 font-medium">Departments</th>
                <th scope="col" className="px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((s) => (
                <ClickableRow key={s.id} href={`/${schoolId}/staff/${s.id}`}>
                  <td className="px-3 py-2"><Link className="font-medium link" href={`/${schoolId}/staff/${s.id}`}>{s.name}</Link>{s.dateJoined && <span className="block text-xs text-muted-foreground">Joined {dateOnly(s.dateJoined)}</span>}</td>
                  <td className="px-3 py-2">{s.staffNumber ?? "—"}</td>
                  <td className="px-3 py-2">{STAFF_TYPE[s.staffType]}</td>
                  <td className="px-3 py-2">{s.designation?.name ?? "—"}</td>
                  <td className="px-3 py-2">{s.departments.map((d) => d.name).join(", ") || "—"}</td>
                  <td className="px-3 py-2"><Badge tone={staffTone(s.status)}>{STAFF_STATUS[s.status]}</Badge></td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager page={current} pageSize={pageSize} total={total} href={link} noun="staff" />
    </div>
  );
}
