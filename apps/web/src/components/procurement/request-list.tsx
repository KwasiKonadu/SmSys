import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Moment } from "@/components/moment";
import { PRIORITY, REQUEST_STATUS, type RequestOptions, type RequestSummary, statusLabel, statusToneOf } from "@/components/procurement/request-types";
import { ToolbarControls } from "@/components/shell/toolbar";
import { Badge } from "@/components/ui/badge";
import { DateInput } from "@/components/ui/date-input";
import { ClickableRow } from "@/components/ui/clickable-row";
import { Pager } from "@/components/ui/pager";
import { Alert } from "@/components/ui/section";
import { formatMoney } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

const VIEWS = {
  requests: {
    title: "My requests",
    intro: "Supplies you have asked the school for. A request is not a purchase.",
    empty: "You have not made any requests yet.",
    search: "Item, reason or number…",
  },
  approvals: {
    title: "Approvals",
    intro: "Requests waiting for approval. Those waiting longest come first.",
    empty: "Nothing is waiting for approval.",
    search: "Person, item or number…",
  },
  all: {
    title: "All requests",
    intro: "Every procurement request in the school, drafts included.",
    empty: "No requests have been made yet.",
    search: "Person, item or number…",
  },
};
export type ListView = keyof typeof VIEWS;

const SORTS = { "": "Usual order", "created:desc": "Newest first", "created:asc": "Oldest first", "activity:desc": "Recently active", "activity:asc": "Least recently active" };

export interface ListProps {
  view: ListView;
  params: Promise<{ schoolId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** A page of requests, searched, filtered, ordered and counted by the API. */
export async function RequestList({ view, params, searchParams }: ListProps) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const one = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string).trim() : "");
  const mine = view === "requests";
  // Approvals is about what is waiting, so that is shown unless something else is asked for.
  const usual = view === "approvals" ? "SUBMITTED" : "ALL";
  const status = one("status") || usual;
  const page = /^\d+$/.test(one("page")) ? one("page") : "1";
  const filters = ["search", "priority", "departmentId", "createdFrom", "createdTo", "sort"];
  const query = new URLSearchParams();
  for (const key of filters) if (one(key)) query.set(key, one(key));
  const asked = new URLSearchParams([...query, ["page", page]]);
  const [sort, order] = one("sort").split(":");
  if (sort) asked.set("sort", sort);
  if (order) asked.set("order", order);
  if (status !== "ALL") asked.set("status", status);

  const api = `/schools/${schoolId}/procurement`;
  const base = `/${schoolId}/procurement/${view}`;
  const can = await schoolPermissions(schoolId);
  const create = mine && can.has("school.procurement.requests.create");
  const [list, options] = await Promise.all([
    serverGet<{ items: RequestSummary[]; total: number; pageSize: number; departments?: { id: string; name: string }[] }>(`${api}/${mine ? "requests" : "school-requests"}?${asked}`),
    create ? serverGet<RequestOptions>(`${api}/request-options`) : null,
  ]);
  const words = VIEWS[view];
  if (list.status === "unauthenticated") redirect("/login?reason=expired");
  if (list.status === "forbidden") return <Alert tone="warn">{mine ? "You do not have access to procurement requests in this school." : "You do not have access to the school's procurement requests."}</Alert>;
  if (list.status !== "ok") notFound();
  const { items, total, pageSize, departments = [] } = list.data;
  const may = options?.status === "ok" ? options.data : null;
  const filtered = query.size > 0 || status !== usual;
  const link = (p: number) => `${base}?${new URLSearchParams([...query, ["status", status], ["page", String(p)]])}`;
  const control = "h-9 px-3 text-sm";

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">{words.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{words.intro}</p>
      </div>
      {may && !may.eligible && <Alert tone="warn">{may.message}</Alert>}

      <form method="get" aria-label="Filter requests" className="data-toolbar">
        <Filter id="search" label="Search">
          <input id="filter-search" name="search" defaultValue={one("search")} placeholder={words.search} className={`${control} w-60`} />
        </Filter>
        <Filter id="status" label="Status">
          <select id="filter-status" name="status" defaultValue={status} className={control}>
            <option value="ALL">Any status</option>
            {Object.entries(REQUEST_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            <option value="BLOCKED">Blocked</option>
          </select>
        </Filter>
        <Filter id="priority" label="Priority">
          <select id="filter-priority" name="priority" defaultValue={one("priority")} className={control}>
            <option value="">Any priority</option>
            {Object.entries(PRIORITY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Filter>
        {departments.length > 0 && (
          <Filter id="department" label="Department">
            <select id="filter-department" name="departmentId" defaultValue={one("departmentId")} className={control}>
              <option value="">Any department</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Filter>
        )}
        <Filter id="from" label="Created from">
          <DateInput id="filter-from" name="createdFrom" defaultValue={one("createdFrom")} className={control} />
        </Filter>
        <Filter id="to" label="Created to">
          <DateInput id="filter-to" name="createdTo" defaultValue={one("createdTo")} className={control} />
        </Filter>
        <Filter id="sort" label="Sort by">
          <select id="filter-sort" name="sort" defaultValue={one("sort")} className={control}>
            {Object.entries(SORTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Filter>
        <button type="submit" className="btn btn-outline">Apply filters</button>
        {filtered && <Link className="text-xs link" href={base}>Clear filters</Link>}
        <ToolbarControls />
        {create && <div className="toolbar-actions">{may?.eligible && <Link className="btn btn-primary" href={`${base}/new`}>New request</Link>}</div>}
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filtered ? "No requests match these filters." : words.empty}</p>
      ) : (
        <div className="table-card">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{mine ? "My procurement requests" : "Procurement requests"}</caption>
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                {["Reference", mine ? "Department" : "Requester", "Reason", "Estimated total", "Priority", "Status", "Submitted", "Last activity"].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((r) => (
                <ClickableRow key={r.id} href={`${base}/${r.id}`}>
                  <td className="px-3 py-2"><Link className="font-medium link" href={`${base}/${r.id}`}>{r.reference}</Link></td>
                  <td className="px-3 py-2">
                    {mine ? (r.department?.name ?? "—") : r.requester}
                    {!mine && r.department && <span className="block text-xs text-muted-foreground">{r.department.name}</span>}
                  </td>
                  <td className="px-3 py-2">
                    <span className="block max-w-xs truncate">{r.reason}</span>
                    <span className="block text-xs text-muted-foreground">{r.totals.lineCount} item(s)</span>
                  </td>
                  <td className="px-3 py-2">{r.totals.estimatedTotal ? formatMoney(r.totals.estimatedTotal, r.currency) : "—"}</td>
                  <td className="px-3 py-2">{PRIORITY[r.priority]}</td>
                  <td className="px-3 py-2">
                    <Badge tone={statusToneOf(r)}>{statusLabel(r)}</Badge>
                    {r.status === "SUBMITTED" && r.approval && <span className="mt-1 block text-xs text-muted-foreground">{r.approval.levelName} ({r.approval.level} of {r.approval.levels})</span>}
                    {r.completedAt && <span className="mt-1 block text-xs text-muted-foreground"><Moment value={r.completedAt} /></span>}
                  </td>
                  <td className="px-3 py-2"><Moment value={r.submittedAt} /></td>
                  <td className="px-3 py-2"><Moment value={r.lastActivityAt} /></td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager page={Number(page)} pageSize={pageSize} total={total} href={link} noun="requests" />
    </div>
  );
}

function Filter({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`filter-${id}`} className="text-xs font-medium text-muted-foreground">{label}</label>
      {children}
    </div>
  );
}
