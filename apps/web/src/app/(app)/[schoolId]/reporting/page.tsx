import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import type { ReportInfo } from "@/components/reporting/types";
import { Alert, Section } from "@/components/ui/section";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Reporting · School Management" };

export default function ReportingPage(props: PageProps<"/[schoolId]/reporting">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const result = await serverGet<{ items: ReportInfo[] }>(`/schools/${schoolId}/reporting/reports`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status === "forbidden") return <Alert tone="warn">You do not have access to reports.</Alert>;
  if (result.status !== "ok") notFound();
  const categories = [...new Set(result.data.items.map((r) => r.category))];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Reporting</h1>
        <p className="mt-1 text-sm text-foreground/70">The reports your role may read.</p>
      </div>
      {categories.length === 0 && <Alert tone="info">Your role has no reports. Ask a school administrator for the permissions you need.</Alert>}
      {categories.map((category) => (
        <Section key={category} title={category}>
          <ul aria-label={`${category} reports`} className="grid gap-3 sm:grid-cols-2">
            {result.data.items.filter((r) => r.category === category).map((r) => (
              <li key={r.key}>
                <Link className="text-sm font-medium underline" href={`/${schoolId}/reporting/${r.key}`}>{r.name}</Link>
                <p className="text-sm text-foreground/70">{r.description}</p>
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}
