import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate, SCHOOL_TYPES, STAGES, stageTone } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import type { PlatformList, Stage } from "@/lib/types";

export const metadata = { title: "Schools and registrations · School Management" };

type Search = { [key: string]: string | string[] | undefined };
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function SchoolsPage(props: PageProps<"/platform/schools">) {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Schools and registrations</h1>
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

  const query = new URLSearchParams();
  if (q) query.set("q", q);
  if (stage in STAGES) query.set("stage", stage);
  if (/^[A-Z]{2}$/.test(country)) query.set("country", country);
  if (schoolType in SCHOOL_TYPES) query.set("schoolType", schoolType);
  query.set("page", String(page));

  const result = await serverGet<PlatformList>(`/platform/registrations?${query}`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") return <p className="text-sm text-foreground/70">You do not have access to this list.</p>;
  const { items, total, pageSize } = result.data;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  const link = (target: number) => {
    const next = new URLSearchParams(query);
    next.set("page", String(target));
    return `/platform/schools?${next}`;
  };

  return (
    <>
      <form method="get" className="grid gap-3 rounded-lg border border-foreground/15 p-4 sm:grid-cols-[2fr_1fr_1fr_6rem_auto] sm:items-end">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Search
          <input name="q" defaultValue={q} placeholder="School, registrant, email, registration number" className="h-10 rounded-md border border-foreground/25 bg-transparent px-3 font-normal" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Stage
          <select name="stage" defaultValue={stage} className="h-10 rounded-md border border-foreground/25 bg-transparent px-2 font-normal">
            <option value="">All</option>
            {Object.entries(STAGES).filter(([key]) => key !== "APPROVED").map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          School type
          <select name="schoolType" defaultValue={schoolType} className="h-10 rounded-md border border-foreground/25 bg-transparent px-2 font-normal">
            <option value="">All</option>
            {Object.entries(SCHOOL_TYPES).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Country
          <input name="country" defaultValue={country} maxLength={2} placeholder="GH" className="h-10 rounded-md border border-foreground/25 bg-transparent px-3 font-normal uppercase" />
        </label>
        <Button type="submit">Filter</Button>
      </form>

      <p className="text-sm text-foreground/70">
        {total} result{total === 1 ? "" : "s"}. Registrants&apos; unsubmitted drafts are not listed.
      </p>

      {items.length === 0 ? (
        <p className="text-sm">Nothing matches.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-foreground/15">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-foreground/15 bg-foreground/5">
              <tr>
                <th className="px-4 py-2 font-medium">School</th>
                <th className="px-4 py-2 font-medium">Stage</th>
                <th className="px-4 py-2 font-medium">Type</th>
                <th className="px-4 py-2 font-medium">Location</th>
                <th className="px-4 py-2 font-medium">Registrant</th>
                <th className="px-4 py-2 font-medium">Submitted</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/10">
              {items.map((r) => (
                <tr key={r.id} className="hover:bg-foreground/5">
                  <td className="px-4 py-2">
                    <Link href={`/platform/schools/${r.id}`} className="font-medium underline">
                      {r.name ?? "Untitled registration"}
                    </Link>
                    {r.createdByPlatform && <span className="ml-2 text-xs text-foreground/60">created by platform</span>}
                  </td>
                  <td className="px-4 py-2">
                    <Badge tone={stageTone(r.stage as Stage)}>{STAGES[r.stage as Stage]}</Badge>
                  </td>
                  <td className="px-4 py-2">{r.schoolType ? SCHOOL_TYPES[r.schoolType] : "—"}</td>
                  <td className="px-4 py-2">{[r.district, r.region, r.countryCode].filter(Boolean).join(", ")}</td>
                  <td className="px-4 py-2">{r.registrantName ?? "—"}</td>
                  <td className="px-4 py-2">{formatDate(r.submittedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-between text-sm">
          {page > 1 ? <Link href={link(page - 1)} className="underline">Previous</Link> : <span />}
          <span>
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={link(page + 1)} className="underline">Next</Link> : <span />}
        </nav>
      )}
    </>
  );
}
