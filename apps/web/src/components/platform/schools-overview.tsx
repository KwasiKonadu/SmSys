import { ToolbarControls } from "@/components/shell/toolbar";
import { Stat, Stats } from "@/components/reporting/widgets";
import Link from "next/link";
import { Pager } from "@/components/ui/pager";
import { OnboardSchool } from "@/components/platform/onboard-school";
import { SchoolActions } from "@/components/platform/school-actions";
import { ClickableRow } from "@/components/ui/clickable-row";
import { Badge } from "@/components/ui/badge";
import { formatDate, STAGES, stageTone } from "@/lib/labels";
import { getAccess, serverGet } from "@/lib/server-api";
import type { PlatformSchools } from "@/lib/types";

const SCHOOL_STATUSES = ["APPROVED", "SETUP_IN_PROGRESS", "OPERATIONAL", "SUSPENDED"] as const;

/** The platform's front page: how many schools there are, the list of them, and adding one. */
export async function SchoolsOverview({ q, status: asked, page }: { q: string; status: string; page: number }) {
  const status = SCHOOL_STATUSES.find((s) => s === asked);
  const filters: Record<string, string> = { ...(q ? { q } : {}), ...(status ? { status } : {}) };
  const query = new URLSearchParams({ page: String(page), ...filters });
  const [result, access] = await Promise.all([serverGet<PlatformSchools>(`/platform/schools?${query}`), getAccess()]);
  if (result.status !== "ok") return null;
  const { stats, items, total, pageSize, awaitingReview } = result.data;
  const can = new Set(access?.platform.permissions);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const href = (to: number) => `/platform?${new URLSearchParams({ page: String(to), ...filters })}`;

  return (
    <div className="flex flex-col gap-5">
      <h1 className="page-title">Schools</h1>

      <Stats>
        <Stat label="Total schools" value={stats.total} />
        <Stat label="Active" value={stats.active} />
        <Stat label="Inactive" value={stats.inactive} />
        <Stat label="New this month" value={stats.newThisMonth} />
      </Stats>

      {awaitingReview > 0 && (
        <p className="text-sm">
          <Link href="/platform/schools?stage=SUBMITTED" className="link">
            {awaitingReview} registration{awaitingReview === 1 ? "" : "s"} waiting for review
          </Link>
        </p>
      )}

      <form action="/platform" role="search" className="data-toolbar">
        <div>
          <input name="q" defaultValue={q} placeholder="Search by name or address" aria-label="Search schools" className="w-full px-3 py-2 text-sm" />
        </div>
        <div>
          <select name="status" aria-label="Status" defaultValue={status ?? ""} className="px-2 text-sm">
            <option value="">All statuses</option>
            {SCHOOL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STAGES[s]}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn btn-outline">
          Search
        </button>
        <ToolbarControls />
        {can.has("platform.registrations.approve") && (
          <div className="toolbar-actions">
            <OnboardSchool />
          </div>
        )}
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{q || status ? "No school matches." : "No schools yet."}</p>
      ) : (
        <div className="table-card">
          <table aria-label="Schools" className="w-full min-w-[40rem] text-left text-sm">
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                {["School", "Administrator", "Phone", "Added", "Invitation", "Status", "Actions"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((school) => (
                <ClickableRow key={school.id} href={school.registrationId ? `/platform/schools/${school.registrationId}` : undefined} className="align-top">
                  <td className="px-3 py-2 font-medium">
                    {school.registrationId ? (
                      <Link href={`/platform/schools/${school.registrationId}`}>
                        {school.name}
                      </Link>
                    ) : (
                      school.name
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {school.administrator.name ?? "None"}
                    {school.administrator.email && <span className="block text-muted-foreground">{school.administrator.email}</span>}
                  </td>
                  <td className="px-3 py-2">{school.phone}</td>
                  <td className="px-3 py-2">{formatDate(school.createdAt)}</td>
                  <td className="px-3 py-2">
                    {school.administrator.accepted ? <Badge tone="good">Accepted</Badge> : <Badge tone="warn">Not yet accepted</Badge>}
                  </td>
                  <td className="px-3 py-2">
                    <Badge tone={stageTone(school.status)}>{STAGES[school.status]}</Badge>
                  </td>
                  <td className="px-3 py-2">
                    {(() => {
                      const { accepted, name, email } = school.administrator;
                      const canChangeAddress = can.has("platform.schools.manage");
                      const invite = !accepted && name && email && can.has("platform.registrations.approve") ? { name, email } : undefined;
                      return canChangeAddress || invite ? (
                        <SchoolActions schoolId={school.id} school={school.name} slug={school.slug} canChangeAddress={canChangeAddress} invite={invite} />
                      ) : (
                        "—"
                      );
                    })()}
                  </td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && <Pager page={page} pageSize={pageSize} total={total} href={href} />}
    </div>
  );
}
