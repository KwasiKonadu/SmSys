import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { RequestForm } from "@/components/procurement/request-form";
import type { RequestOptions } from "@/components/procurement/request-types";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Alert, Section } from "@/components/ui/section";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "New request · School Management" };

export default function NewRequestPage(props: PageProps<"/[schoolId]/procurement/requests/new">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const options = await serverGet<RequestOptions>(`/schools/${schoolId}/procurement/request-options`);
  if (options.status === "unauthenticated") redirect("/login?reason=expired");
  if (options.status === "forbidden") return <Alert tone="warn">You do not have permission to raise procurement requests in this school.</Alert>;
  if (options.status !== "ok") notFound();

  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb items={[{ label: "My requests", href: `/${schoolId}/procurement/requests` }, { label: "New request" }]} />
      <h1 className="page-title">New request</h1>
      {options.data.eligible ? (
        <Section title="About this request">
          <RequestForm schoolId={schoolId} slug={schoolId} departments={options.data.departments} />
        </Section>
      ) : (
        <Alert tone="warn">{options.data.message}</Alert>
      )}
    </div>
  );
}
