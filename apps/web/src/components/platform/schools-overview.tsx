import Link from "next/link";
import { InvitationLink } from "@/components/platform/invitation-link";
import { OnboardSchool } from "@/components/platform/onboard-school";
import { SchoolAddress } from "@/components/platform/school-address";
import { Badge } from "@/components/ui/badge";
import { formatDate, STAGES, stageTone } from "@/lib/labels";
import { getAccess, serverGet } from "@/lib/server-api";
import type { PlatformSchools } from "@/lib/types";

/** The platform's front page: how many schools there are, the list of them, and adding one. */
export async function SchoolsOverview({ q, page }: { q: string; page: number }) {
  const query = new URLSearchParams({ page: String(page), ...(q ? { q } : {}) });
  const [result, access] = await Promise.all([serverGet<PlatformSchools>(`/platform/schools?${query}`), getAccess()]);
  if (result.status !== "ok") return null;
  const { stats, items, total, pageSize, awaitingReview } = result.data;
  const can = new Set(access?.platform.permissions);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const href = (to: number) => `/platform?${new URLSearchParams({ page: String(to), ...(q ? { q } : {}) })}`;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Schools</h1>
        {can.has("platform.registrations.approve") && <OnboardSchool />}
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {(
          [
            ["Total schools", stats.total],
            ["Active", stats.active],
            ["Inactive", stats.inactive],
            ["New this month", stats.newThisMonth],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse rounded-lg border border-foreground/15 p-4">
            <dt className="text-sm text-foreground/70">{label}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      {awaitingReview > 0 && (
        <p className="text-sm">
          <Link href="/platform/schools?stage=SUBMITTED" className="underline">
            {awaitingReview} registration{awaitingReview === 1 ? "" : "s"} waiting for review
          </Link>
        </p>
      )}

      <form action="/platform" role="search" className="flex max-w-sm gap-2">
        <input name="q" defaultValue={q} placeholder="Search by name or address" aria-label="Search schools" className="w-full rounded-md border border-foreground/25 bg-background px-3 py-2 text-sm" />
        <button type="submit" className="rounded-md border border-foreground/25 px-3 text-sm">
          Search
        </button>
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-foreground/70">{q ? "No school matches that search." : "No schools yet."}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-foreground/15">
          <table aria-label="Schools" className="w-full min-w-[40rem] text-left text-sm">
            <thead className="border-b border-foreground/10 text-foreground/70">
              <tr>
                {["School", "Address", "Administrator", "Phone", "Added", "Status"].map((h) => (
                  <th key={h} scope="col" className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/10">
              {items.map((school) => (
                <tr key={school.id} className="align-top">
                  <td className="px-3 py-2 font-medium">
                    {school.registrationId ? (
                      <Link href={`/platform/schools/${school.registrationId}`} className="underline">
                        {school.name}
                      </Link>
                    ) : (
                      school.name
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <SchoolAddress schoolId={school.id} slug={school.slug} canChange={can.has("platform.schools.manage")} />
                  </td>
                  <td className="px-3 py-2">
                    {school.administrator.name ?? "None"}
                    {school.administrator.email && <span className="block text-foreground/60">{school.administrator.email}</span>}
                    {!school.administrator.accepted && <span className="block text-amber-700">Not yet accepted</span>}
                    {!school.administrator.accepted && school.administrator.name && school.administrator.email && can.has("platform.registrations.approve") && (
                      <InvitationLink schoolId={school.id} name={school.administrator.name} email={school.administrator.email} />
                    )}
                  </td>
                  <td className="px-3 py-2">{school.phone}</td>
                  <td className="px-3 py-2">{formatDate(school.createdAt)}</td>
                  <td className="px-3 py-2">
                    <Badge tone={stageTone(school.status)}>{STAGES[school.status]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <p className="flex gap-3 text-sm">
          {page > 1 && <Link className="underline" href={href(page - 1)}>Previous</Link>}
          <span>
            Page {page} of {pages}
          </span>
          {page < pages && <Link className="underline" href={href(page + 1)}>Next</Link>}
        </p>
      )}
    </div>
  );
}
