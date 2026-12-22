import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { CompleteSetup } from "@/components/school/complete-setup";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { getOverview, schoolPermissions } from "@/lib/school";

export const metadata = { title: "School setup · School Management" };

/** Where each setup item is completed. Items without a link are handled by the platform team. */
const WHERE: Record<string, string> = {
  school_profile: "/settings",
  academic_year: "/academic-years",
  academic_periods: "/academic-years",
  academic_structure: "/structure",
  subjects: "/subjects",
};

export default function SetupPage(props: PageProps<"/[schoolId]">) {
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
  const { setup } = await searchParams;
  const result = await getOverview(schoolId);
  if (result.status !== "ok") notFound();
  const { data: school } = result;
  const can = await schoolPermissions(schoolId);
  const { items, complete } = school.setup;
  // Once setup is finished the school's home is its dashboard. The account menu's Setup entry still opens this page.
  const dashboard = [...can].some((k) => k.endsWith(".reports.read") || k === "school.reports.operational.read");
  if ((complete || school.status === "OPERATIONAL") && dashboard && setup === undefined) redirect(`/${schoolId}/dashboard`);
  const required = items.filter((i) => i.required);
  const done = required.filter((i) => i.complete).length;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">School setup</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {school.status === "OPERATIONAL"
            ? "Setup is finished and the school is operational. You can still change any of this later."
            : `${done} of ${required.length} required steps done.`}
        </p>
      </div>

      {school.status === "OPERATIONAL" ? (
        <Alert tone="good">The school is operational.</Alert>
      ) : (
        complete && <Alert tone="good">Everything required is done. The school can be opened.</Alert>
      )}

      <Section title="Checklist" description="Required steps must be done before the school can open. Recommended steps can wait.">
        <ul className="flex flex-col divide-y divide-border" aria-label="Setup checklist">
          {items.map((item) => (
            <li key={item.key} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="flex items-start gap-3">
                <Badge tone={item.complete ? "good" : item.required ? "warn" : "neutral"}>
                  {item.complete ? "Done" : item.required ? "To do" : "Recommended"}
                </Badge>
                <div>
                  <p className="text-sm font-medium">{item.label}</p>
                  {item.detail && <p className="text-sm text-muted-foreground">{item.detail}</p>}
                  {!WHERE[item.key] && !item.complete && (
                    <p className="text-sm text-muted-foreground">Handled by the platform team.</p>
                  )}
                </div>
              </div>
              {WHERE[item.key] && (
                <Link href={`/${schoolId}${WHERE[item.key]}`} className="text-sm link">
                  {item.complete ? "Review" : "Set up"}
                </Link>
              )}
            </li>
          ))}
        </ul>
      </Section>

      {school.status === "SETUP_IN_PROGRESS" &&
        (can.has("school.setup.complete") ? (
          <CompleteSetup schoolId={schoolId} ready={complete} />
        ) : (
          <p className="text-sm text-muted-foreground">Only a school administrator can open the school.</p>
        ))}
    </div>
  );
}
