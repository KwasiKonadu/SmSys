import { Ban, BarChart3, Building2, CheckCheck, Clock, FileText, Layers, ListChecks, LineChart, XCircle } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { BarGraph } from "@/components/dashboard/charts-lazy";
import { Card } from "@/components/dashboard/parts";
import { Moment } from "@/components/moment";
import type { FilterInfo } from "@/components/reporting/types";
import { BarList, Stat, Stats } from "@/components/reporting/widgets";
import { ToolbarControls } from "@/components/shell/toolbar";
import { DateInput } from "@/components/ui/date-input";
import { Alert } from "@/components/ui/section";
import { formatMoney } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";

interface Money { currency: string; value: string }
interface Recent { id: string; reference: string; requester: string; at: string }
interface Overview {
  scope: "school" | "own";
  filters: Record<string, string | number>;
  filterInfo: FilterInfo[];
  counts: { total: number; draft: number; awaiting: number; blocked: number; approved: number; rejected: number; cancelled: number };
  awaitingMyDecision: number | null;
  completedApprovals: number;
  byLevel: { level: number; name: string; requests: number }[];
  performance: { level: number; name: string; decisions: number; approvals: number; averageHours: string }[];
  values: Record<"submitted" | "awaiting" | "approved" | "rejected" | "cancelled", Money[]>;
  overTime: { month: string; requests: number }[];
  valueOverTime: { month: string; currency: string; value: string }[];
  byDepartment: { departmentId: string | null; department: string; requests: number }[];
  recent: Record<"submitted" | "approved" | "rejected" | "cancelled" | "blocked", Recent[]>;
  generatedAt: string;
}

const REPORTS = [
  ["procurement-requests", "Request summary"],
  ["procurement-status", "Request status"],
  ["procurement-pending", "Pending approvals"],
  ["procurement-approvals", "Approval performance"],
  ["procurement-value", "Estimated value"],
  ["procurement-requesters", "Requester activity"],
];
const RECENT = [
  ["submitted", "Recently submitted", "Nothing has been submitted."],
  ["approved", "Recently approved", "Nothing has been approved."],
  ["rejected", "Recently rejected", "Nothing has been rejected."],
  ["cancelled", "Recently cancelled", "Nothing has been cancelled."],
  ["blocked", "Blocked now", "No request is blocked."],
] as const;

const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });

export async function ProcurementDashboard({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { schoolId } = await params;
  const raw = await searchParams;
  const asked = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) if (typeof value === "string" && value.trim()) asked.set(key, value.trim());
  const result = await serverGet<Overview>(`/schools/${schoolId}/procurement/dashboard?${asked}`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status === "forbidden") return <Alert tone="warn">You do not have access to procurement requests in this school.</Alert>;
  const base = `/${schoolId}/procurement`;
  // A filter from an old or edited address can name something that is not there.
  if (result.status !== "ok") {
    if (asked.size === 0) notFound();
    return <Alert tone="error">These filters could not be applied. <Link className="link" href={`${base}/dashboard`}>Clear them</Link>.</Alert>;
  }
  const d = result.data;
  const school = d.scope === "school";
  const filters = Object.fromEntries(Object.entries(d.filters).map(([k, v]) => [k, String(v)]));
  const report = (key: string, extra: Record<string, string> = {}) => `/${schoolId}/reporting/${key}?${new URLSearchParams({ ...filters, ...extra })}`;

  /** The requests behind a figure, listed with the same filters; nothing where no list can match them exactly. */
  const behind = (count: number, status?: string) => {
    if (count === 0) return undefined;
    const chosen = filters.requestStatus;
    if (status === "EVER_SUBMITTED" && chosen) return undefined;
    if (status === "CANCELLED" && chosen === "EVER_SUBMITTED") return undefined;
    const wanted = chosen === "BLOCKED" ? chosen : (status ?? chosen);
    if (school) return report("procurement-requests", wanted ? { requestStatus: wanted } : {});
    // A person's own list cannot narrow by category or level, nor pick out what was once submitted.
    if (filters.departmentId || filters.procurementCategoryId || filters.approvalLevel || wanted === "EVER_SUBMITTED") return undefined;
    const q = new URLSearchParams();
    if (wanted) q.set("status", wanted);
    if (filters.priority) q.set("priority", filters.priority);
    if (filters.from) q.set("createdFrom", filters.from);
    if (filters.to) q.set("createdTo", filters.to);
    return `${base}/requests?${q}`;
  };
  const money = (values: Money[]) => (values.length ? values.map((v) => formatMoney(v.value, v.currency)).join(" · ") : "—");
  const request = (id: string) => `${base}/${school ? "all" : "requests"}/${id}`;
  const currencies = [...new Set(d.valueOverTime.map((v) => v.currency))];
  const c = d.counts;
  const control = "h-9 px-3 text-sm";

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">Procurement dashboard</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {school ? "Every request in the school." : "Your own requests only."} Dates filter by the day a request was created. Figures as of <Moment value={d.generatedAt} />.
        </p>
        <p className="mt-1 text-sm text-muted-foreground">Values are estimates entered on requests. They are not purchases or money spent.</p>
      </div>

      <form method="get" aria-label="Filter dashboard" className="data-toolbar">
        {d.filterInfo.map((f) => (
          <div key={f.key} className="flex flex-col gap-1.5">
            <label htmlFor={`f-${f.key}`} className="text-xs font-medium text-muted-foreground">{f.label}</label>
            {f.type === "choice" ? (
              <select id={`f-${f.key}`} name={f.key} defaultValue={filters[f.key] ?? ""} className={control}>
                <option value="">{`Any ${f.label.toLowerCase()}`}</option>
                {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : (
              <DateInput id={`f-${f.key}`} name={f.key} defaultValue={filters[f.key] ?? ""} className={control} />
            )}
          </div>
        ))}
        <button type="submit" className="btn btn-outline">Apply filters</button>
        {asked.size > 0 && <Link className="text-xs link" href={`${base}/dashboard`}>Clear filters</Link>}
        <ToolbarControls />
      </form>

      {c.total === 0 && <Alert tone="info">{asked.size > 0 ? "No requests match these filters." : "No requests have been made yet."}</Alert>}

      <section aria-labelledby="requests-heading" className="flex flex-col gap-3">
        <h2 id="requests-heading" className="text-base font-semibold">Requests</h2>
        <Stats>
          <Stat icon={FileText} label="All requests" value={c.total} href={behind(c.total)} wholeCard />
          <Stat label="Drafts" value={c.draft} href={behind(c.draft, "DRAFT")} wholeCard />
          <Stat icon={Clock} tone="sky" label="Awaiting approval" value={c.awaiting} hint="Blocked ones included" href={behind(c.awaiting, "SUBMITTED")} wholeCard />
          <Stat icon={Ban} tone="amber" label="Blocked" value={c.blocked} hint="No eligible approver" href={behind(c.blocked, "BLOCKED")} wholeCard />
          <Stat icon={CheckCheck} tone="emerald" label="Fully approved" value={c.approved} href={behind(c.approved, "APPROVED")} wholeCard />
          <Stat icon={XCircle} tone="rose" label="Rejected" value={c.rejected} href={behind(c.rejected, "REJECTED")} wholeCard />
          <Stat label="Cancelled" value={c.cancelled} href={behind(c.cancelled, "CANCELLED")} wholeCard />
          {d.awaitingMyDecision !== null && <Stat icon={ListChecks} tone="sky" label="Awaiting your decision" value={d.awaitingMyDecision} hint="Not your own requests" href={`${base}/approvals`} wholeCard />}
          <Stat label="Approvals given" value={d.completedApprovals} hint="One for each level approved" href={school && d.completedApprovals > 0 ? report("procurement-approvals") : undefined} wholeCard />
        </Stats>
      </section>

      <section aria-labelledby="value-heading" className="flex flex-col gap-3">
        <h2 id="value-heading" className="text-base font-semibold">Estimated request values</h2>
        <Stats>
          <Stat label="Estimated: all submitted" value={money(d.values.submitted)} hint="Whatever became of them" href={behind(d.values.submitted.length, "EVER_SUBMITTED")} />
          <Stat tone="sky" label="Estimated: awaiting approval" value={money(d.values.awaiting)} href={behind(d.values.awaiting.length, "SUBMITTED")} />
          <Stat tone="emerald" label="Estimated: approved" value={money(d.values.approved)} href={behind(d.values.approved.length, "APPROVED")} />
          <Stat tone="rose" label="Estimated: rejected" value={money(d.values.rejected)} href={behind(d.values.rejected.length, "REJECTED")} />
          <Stat label="Estimated: cancelled" value={money(d.values.cancelled)} hint="Cancelled drafts included" href={behind(d.values.cancelled.length, "CANCELLED")} />
        </Stats>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Status distribution" icon={BarChart3} description="Each request once.">
          <BarList
            label="Status distribution"
            items={[
              { key: "DRAFT", label: "Draft", value: c.draft },
              { key: "SUBMITTED", label: "Awaiting approval", value: c.awaiting - c.blocked },
              { key: "BLOCKED", label: "Blocked", value: c.blocked },
              { key: "APPROVED", label: "Approved", value: c.approved },
              { key: "REJECTED", label: "Rejected", value: c.rejected },
              { key: "CANCELLED", label: "Cancelled", value: c.cancelled },
            // The list behind "awaiting" holds the blocked ones too, so it is linked only when there are none.
            ].map((i) => ({ ...i, href: i.key === "SUBMITTED" && c.blocked > 0 ? undefined : behind(i.value, i.key) }))}
          />
        </Card>
        <Card title="Requests by department" icon={Building2} description="The ten with the most.">
          {d.byDepartment.length === 0 ? <Empty>No requests to count.</Empty> : (
            <BarList
              label="Requests by department"
              items={d.byDepartment.map((x) => ({ key: x.departmentId ?? "none", label: x.department, value: x.requests, href: school && x.departmentId ? report("procurement-requests", { departmentId: x.departmentId }) : undefined }))}
            />
          )}
        </Card>
        <Card title="Requests over time" icon={LineChart} description="By month of creation, the last twelve months that have any.">
          <BarGraph label="Requests over time" unit="count" empty="No requests to plot." placeholders={[]} data={d.overTime.map((m) => ({ label: monthLabel(m.month), value: m.requests, text: `${m.requests} request(s)` }))} />
        </Card>
        {(currencies.length ? currencies : [""]).map((currency) => (
          <Card key={currency} title={`Estimated value over time${currencies.length > 1 ? ` (${currency})` : ""}`} icon={LineChart} description="Estimates, by month of creation.">
            <BarGraph label="Estimated value over time" unit="money" empty="No estimates to plot." placeholders={[]} data={d.valueOverTime.filter((v) => v.currency === currency).map((v) => ({ label: monthLabel(v.month), value: Number(v.value), text: formatMoney(v.value, v.currency) }))} />
          </Card>
        ))}
        <Card title="Waiting at each approval level" icon={Layers}>
          {d.byLevel.length === 0 ? <Empty>Nothing is waiting for approval.</Empty> : (
            <BarList
              label="Waiting at each approval level"
              items={d.byLevel.map((l) => ({ key: String(l.level), label: `${l.level}. ${l.name}`, value: l.requests, href: school ? report("procurement-requests", { requestStatus: filters.requestStatus === "BLOCKED" ? "BLOCKED" : "SUBMITTED", approvalLevel: String(l.level) }) : undefined }))}
            />
          )}
        </Card>
        <Card title="Approval performance by level" icon={Clock} description="Time from reaching a level to its decision." actions={school ? <Link className="link" href={report("procurement-approvals")}>Open report</Link> : undefined}>
          {d.performance.length === 0 ? <Empty>No decisions yet.</Empty> : (
            <table aria-label="Approval performance by level" className="w-full text-left text-sm">
              <thead><tr className="border-b border-navy-200"><th scope="col" className="py-2 font-medium">Level</th><th scope="col" className="py-2 text-right font-medium">Decisions</th><th scope="col" className="py-2 text-right font-medium">Approved</th><th scope="col" className="py-2 text-right font-medium">Average hours</th></tr></thead>
              <tbody className="divide-y divide-border">
                {d.performance.map((p) => (
                  <tr key={p.level}><th scope="row" className="py-2 font-normal">{p.level}. {p.name}</th><td className="py-2 text-right tabular-nums">{p.decisions}</td><td className="py-2 text-right tabular-nums">{p.approvals}</td><td className="py-2 text-right tabular-nums">{p.averageHours}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {RECENT.map(([key, title, none]) => (
          <Card key={key} title={title} icon={key === "blocked" ? Ban : Clock} description={key === "blocked" ? "By last activity: when a request became blocked is not recorded." : undefined}>
            {d.recent[key].length === 0 ? <Empty>{none}</Empty> : (
              <ul aria-label={title} className="divide-y divide-border text-sm">
                {d.recent[key].map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                    <span><Link className="font-medium link" href={request(r.id)}>{r.reference}</Link> <span className="text-muted-foreground">{r.requester}</span></span>
                    <span className="text-xs text-muted-foreground"><Moment value={r.at} /></span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ))}
      </div>

      {school && (
        <Card title="Reports" icon={FileText} description="With the filters above.">
          <ul aria-label="Procurement reports" className="grid gap-2 text-sm sm:grid-cols-3">
            {REPORTS.map(([key, name]) => <li key={key}><Link className="font-medium link" href={report(key)}>{name}</Link></li>)}
          </ul>
        </Card>
      )}
    </div>
  );
}

const Empty = ({ children }: { children: string }) => <p className="text-sm text-muted-foreground">{children}</p>;
