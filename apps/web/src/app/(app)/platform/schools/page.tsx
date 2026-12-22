import { ToolbarControls } from "@/components/shell/toolbar";
import { Pager } from "@/components/ui/pager";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ClickableRow } from "@/components/ui/clickable-row";
import { formatDate, SCHOOL_TYPES, STAGES, stageTone } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import type { PlatformList, Stage } from "@/lib/types";

export const metadata = { title: "Registrations · School Management" };

/** Applications that are not yet schools. Approved ones are on the Schools page. */
const OPEN_STAGES: Stage[] = ["DRAFT", "SUBMITTED", "IN_REVIEW", "RETURNED", "REJECTED"];

type Search = { [key: string]: string | string[] | undefined };
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function SchoolsPage(props: PageProps<"/platform/schools">) {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="page-title">Registrations</h1>
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}

async function Content({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const q = first(search.q).trim();
  const stage = first(search.stage);
  const country = first(search.country).trim().toUpperCase();
  const schoolType = first(search.schoolType);
  const page = Math.max(1, Number(first(search.page)) || 1);

  const query = new URLSearchParams({ unapproved: "true" });
  if (q) query.set("q", q);
  if (OPEN_STAGES.includes(stage as Stage)) query.set("stage", stage);
  if (/^[A-Z]{2}$/.test(country)) query.set("country", country);
  if (schoolType in SCHOOL_TYPES) query.set("schoolType", schoolType);
  query.set("page", String(page));

  const result = await serverGet<PlatformList>(`/platform/registrations?${query}`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") return <p className="text-sm text-muted-foreground">You do not have access to this list.</p>;
  const { items, total, pageSize } = result.data;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  const link = (target: number) => {
    const next = new URLSearchParams(query);
    next.set("page", String(target));
    return `/platform/schools?${next}`;
  };

  return (
    <>
      <form method="get" className="data-toolbar">
        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
          <span className="sr-only">Search</span>
          <input name="q" defaultValue={q} placeholder="Search schools…" className="h-9 px-3 text-sm" />
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
          <span className="sr-only">Stage</span>
          <select name="stage" defaultValue={stage} className="h-9 px-2 text-sm">
            <option value="">All stages</option>
            {OPEN_STAGES.map((key) => (
              <option key={key} value={key}>
                {STAGES[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
          <span className="sr-only">School type</span>
          <select name="schoolType" defaultValue={schoolType} className="h-9 px-2 text-sm">
            <option value="">All school types</option>
            {Object.entries(SCHOOL_TYPES).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
          <span className="sr-only">Country</span>
          <input name="country" defaultValue={country} maxLength={2} placeholder="Country" className="h-9 px-3 uppercase text-sm" />
        </label>
        <Button type="submit" variant="secondary">Filter</Button>
      <ToolbarControls />
</form>


      {items.length === 0 ? (
        <p className="text-sm">Nothing matches.</p>
      ) : (
        <div className="table-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-navy-200 bg-muted">
              <tr>
                <th className="px-4 py-2 font-medium">School</th>
                <th className="px-4 py-2 font-medium">Stage</th>
                <th className="px-4 py-2 font-medium">Type</th>
                <th className="px-4 py-2 font-medium">Location</th>
                <th className="px-4 py-2 font-medium">Registrant</th>
                <th className="px-4 py-2 font-medium">Submitted</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((r) => (
                <ClickableRow key={r.id} href={`/platform/schools/${r.id}`} className="hover:bg-muted">
                  <td className="px-4 py-2">
                    <Link href={`/platform/schools/${r.id}`} className="font-medium">
                      {r.name ?? "Untitled registration"}
                    </Link>
                    {r.createdByPlatform && <span className="ml-2 text-xs text-muted-foreground">created by platform</span>}
                  </td>
                  <td className="px-4 py-2">
                    <Badge tone={stageTone(r.stage as Stage)}>{STAGES[r.stage as Stage]}</Badge>
                  </td>
                  <td className="px-4 py-2">{r.schoolType ? SCHOOL_TYPES[r.schoolType] : "—"}</td>
                  <td className="px-4 py-2">{[r.district, r.region, r.countryCode].filter(Boolean).join(", ")}</td>
                  <td className="px-4 py-2">{r.registrantName ?? "—"}</td>
                  <td className="px-4 py-2">{formatDate(r.submittedAt)}</td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <Pager page={page} pageSize={pageSize} total={total} href={link} />
      )}
    </>
  );
}
