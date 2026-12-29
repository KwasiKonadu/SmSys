import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Moment } from "@/components/moment";
import { ImagePanel, ItemActions } from "@/components/procurement/catalogue-panels";
import { type CatalogueCategory, type CatalogueItemDetail, RECORD_STATUS } from "@/components/procurement/types";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Alert, Section } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Catalogue item · School Management" };

export default function CatalogueItemPage(props: PageProps<"/[schoolId]/procurement/catalogue/[itemId]">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; itemId: string }> }) {
  const { schoolId, itemId } = await params;
  const api = `/schools/${schoolId}/procurement`;
  const [found, categoryList, unitList, can] = await Promise.all([
    serverGet<CatalogueItemDetail>(`${api}/items/${itemId}`),
    serverGet<{ items: CatalogueCategory[] }>(`${api}/categories`),
    serverGet<{ items: string[] }>(`${api}/units`),
    schoolPermissions(schoolId),
  ]);
  if (found.status === "unauthenticated") redirect("/login?reason=expired");
  if (found.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s supply catalogue.</Alert>;
  if (found.status !== "ok" || categoryList.status !== "ok" || unitList.status !== "ok") notFound();
  const item = found.data;
  const manage = can.has("school.procurement.catalogue.manage");

  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb items={[{ label: "Supply catalogue", href: `/${schoolId}/procurement/catalogue` }, { label: item.name }]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="page-title">{item.name}</h1>
          <Badge tone={item.status === "ACTIVE" ? "good" : "warn"}>{RECORD_STATUS[item.status]}</Badge>
        </div>
        {manage && <ItemActions key={item.updatedAt} schoolId={schoolId} slug={schoolId} item={item} categories={categoryList.data.items} units={unitList.data.items} />}
      </div>
      {item.category?.status === "INACTIVE" && (
        <Alert tone="warn">The category &quot;{item.category.name}&quot; is inactive. This item stays as it is, but nothing new can be added to that category.</Alert>
      )}
      <Section title="Details">
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <Detail term="Category">{item.category?.name ?? "—"}</Detail>
          <Detail term="Unit of measurement">{item.unit}</Detail>
          <Detail term="Description">{item.description ?? "—"}</Detail>
          <Detail term="Added">{item.createdBy ?? "Unknown"} · <Moment value={item.createdAt} /></Detail>
          <Detail term="Last changed">{item.updatedBy ?? "Unknown"} · <Moment value={item.updatedAt} /></Detail>
        </dl>
      </Section>
      <Section title="Image">
        <ImagePanel schoolId={schoolId} item={item} canManage={manage} />
      </Section>
    </div>
  );
}

function Detail({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-muted-foreground">{term}</dt>
      <dd className="whitespace-pre-line">{children}</dd>
    </div>
  );
}
