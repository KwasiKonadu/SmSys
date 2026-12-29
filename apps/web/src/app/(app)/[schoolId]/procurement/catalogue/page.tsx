import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AddItem } from "@/components/procurement/catalogue-panels";
import { type CatalogueCategory, type CatalogueItem, imageUrl, RECORD_STATUS } from "@/components/procurement/types";
import { ToolbarControls } from "@/components/shell/toolbar";
import { Badge } from "@/components/ui/badge";
import { ClickableRow } from "@/components/ui/clickable-row";
import { Pager } from "@/components/ui/pager";
import { Alert } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Supply catalogue · School Management" };

const FILTERS = ["search", "categoryId", "status"] as const;

export default function CataloguePage(props: PageProps<"/[schoolId]/procurement/catalogue">) {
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
  const api = `/schools/${schoolId}/procurement`;
  const [list, categoryList, unitList, can] = await Promise.all([
    serverGet<{ items: CatalogueItem[]; total: number; pageSize: number }>(`${api}/items?${new URLSearchParams([...query, ["page", page]])}`),
    serverGet<{ items: CatalogueCategory[] }>(`${api}/categories`),
    serverGet<{ items: string[] }>(`${api}/units`),
    schoolPermissions(schoolId),
  ]);
  if (list.status === "unauthenticated") redirect("/login?reason=expired");
  if (list.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s supply catalogue.</Alert>;
  if (list.status !== "ok" || categoryList.status !== "ok" || unitList.status !== "ok") notFound();
  const { items, total, pageSize } = list.data;
  const categories = categoryList.data.items;
  const manage = can.has("school.procurement.catalogue.manage");
  const filtered = FILTERS.some((k) => query.has(k));
  const link = (p: number) => `/${schoolId}/procurement/catalogue?${new URLSearchParams([...query, ["page", String(p)]])}`;
  const select = "h-9 px-3 text-sm";

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">Supply catalogue</h1>
        <p className="mt-1 text-sm text-muted-foreground">The things this school asks for. It is the school&apos;s own list, not a shop or a supplier&apos;s.</p>
      </div>

      {manage && !categories.some((c) => c.status === "ACTIVE") && (
        <Alert tone="info">
          Items are filed under categories. <Link className="link" href={`/${schoolId}/procurement/categories`}>Add an active category</Link> before adding items.
        </Alert>
      )}

      <form method="get" aria-label="Filter catalogue" className="data-toolbar">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-search" className="text-xs font-medium text-muted-foreground">Search</label>
          <input id="filter-search" name="search" defaultValue={query.get("search") ?? ""} placeholder="Search name or description…" className={`${select} w-56`} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-category" className="text-xs font-medium text-muted-foreground">Category</label>
          <select id="filter-category" name="categoryId" defaultValue={query.get("categoryId") ?? ""} className={select}>
            <option value="">All categories</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status === "INACTIVE" ? " (inactive)" : ""}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="filter-status" className="text-xs font-medium text-muted-foreground">Status</label>
          <select id="filter-status" name="status" defaultValue={query.get("status") ?? ""} className={select}>
            <option value="">Any status</option>
            {Object.entries(RECORD_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <button type="submit" className="btn btn-outline">Apply filters</button>
        {filtered && <Link className="text-xs link" href={`/${schoolId}/procurement/catalogue`}>Clear filters</Link>}
        <ToolbarControls />
        <div className="toolbar-actions">
          {manage && categories.some((c) => c.status === "ACTIVE") && <AddItem schoolId={schoolId} slug={schoolId} categories={categories} units={unitList.data.items} />}
        </div>
      </form>

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{filtered ? "No items match these filters." : "No items in the catalogue yet."}</p>
      ) : (
        <div className="table-card">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Catalogue items</caption>
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Item</th>
                <th scope="col" className="px-3 py-2 font-medium">Category</th>
                <th scope="col" className="px-3 py-2 font-medium">Unit</th>
                <th scope="col" className="px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((item) => (
                <ClickableRow key={item.id} href={`/${schoolId}/procurement/catalogue/${item.id}`}>
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-3">
                      {item.image ? (
                        // eslint-disable-next-line @next/next/no-img-element -- served by the authenticated API
                        <img src={imageUrl(schoolId, item)} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded border border-border object-contain" />
                      ) : (
                        <span aria-hidden className="h-9 w-9 shrink-0 rounded border border-dashed border-border" />
                      )}
                      <span className="min-w-0">
                        <Link className="font-medium link" href={`/${schoolId}/procurement/catalogue/${item.id}`}>{item.name}</Link>
                        {item.description && <span className="block max-w-md truncate text-xs text-muted-foreground">{item.description}</span>}
                      </span>
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap items-center gap-2">
                      {item.category?.name ?? "—"}
                      {item.category?.status === "INACTIVE" && <Badge tone="warn">Category inactive</Badge>}
                    </span>
                  </td>
                  <td className="px-3 py-2">{item.unit}</td>
                  <td className="px-3 py-2"><Badge tone={item.status === "ACTIVE" ? "good" : "warn"}>{RECORD_STATUS[item.status]}</Badge></td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager page={Number(page)} pageSize={pageSize} total={total} href={link} noun="items" />
    </div>
  );
}
