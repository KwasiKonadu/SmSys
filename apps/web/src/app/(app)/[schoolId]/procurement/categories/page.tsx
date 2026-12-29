import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AddCategory, CategoryActions } from "@/components/procurement/category-panels";
import { type CatalogueCategory, RECORD_STATUS } from "@/components/procurement/types";
import { ToolbarControls } from "@/components/shell/toolbar";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Catalogue categories · School Management" };

export default function CategoriesPage(props: PageProps<"/[schoolId]/procurement/categories">) {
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
  for (const key of ["search", "status"]) {
    const value = raw[key];
    if (typeof value === "string" && value.trim() !== "") query.set(key, value.trim());
  }
  const [list, can] = await Promise.all([serverGet<{ items: CatalogueCategory[] }>(`/schools/${schoolId}/procurement/categories?${query}`), schoolPermissions(schoolId)]);
  if (list.status === "unauthenticated") redirect("/login?reason=expired");
  if (list.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s supply catalogue.</Alert>;
  if (list.status !== "ok") notFound();
  const { items } = list.data;
  const manage = can.has("school.procurement.catalogue.manage");
  const filtered = query.size > 0;
  const select = "h-9 px-3 text-sm";

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">Catalogue categories</h1>
        <p className="mt-1 text-sm text-muted-foreground">The headings catalogue items are filed under. An inactive category keeps its items but takes no new ones.</p>
      </div>

      <form method="get" aria-label="Filter categories" className="data-toolbar">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-search" className="text-xs font-medium text-muted-foreground">Search</label>
          <input id="filter-search" name="search" defaultValue={query.get("search") ?? ""} placeholder="Search categories…" className={`${select} w-56`} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-status" className="text-xs font-medium text-muted-foreground">Status</label>
          <select id="filter-status" name="status" defaultValue={query.get("status") ?? ""} className={select}>
            <option value="">Any status</option>
            {Object.entries(RECORD_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <button type="submit" className="btn btn-outline">Apply filters</button>
        {filtered && <Link className="text-xs link" href={`/${schoolId}/procurement/categories`}>Clear filters</Link>}
        <ToolbarControls />
        <div className="toolbar-actions">{manage && <AddCategory schoolId={schoolId} />}</div>
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filtered ? "No categories match these filters." : "No categories yet."}</p>
      ) : (
        <div className="table-card">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Categories</caption>
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Category</th>
                <th scope="col" className="px-3 py-2 font-medium">Items</th>
                <th scope="col" className="px-3 py-2 font-medium">Status</th>
                {manage && <th scope="col" className="px-3 py-2 text-right font-medium">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((c) => (
                <tr key={c.id}>
                  <th scope="row" className="px-3 py-2 text-left font-medium">{c.name}</th>
                  <td className="px-3 py-2"><Link className="link" href={`/${schoolId}/procurement/catalogue?categoryId=${c.id}`}>{c.itemCount} item(s)</Link></td>
                  <td className="px-3 py-2"><Badge tone={c.status === "ACTIVE" ? "good" : "warn"}>{RECORD_STATUS[c.status]}</Badge></td>
                  {manage && <td className="px-3 py-2"><CategoryActions key={c.updatedAt} schoolId={schoolId} category={c} /></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
