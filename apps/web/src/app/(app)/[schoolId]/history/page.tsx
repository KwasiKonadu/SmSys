import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Alert, Section } from "@/components/ui/section";
import { describeConfigEvent } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import type { ConfigurationEvent } from "@/lib/types";
import { Moment } from "@/components/moment";

export const metadata = { title: "Configuration history · School Management" };

export default function HistoryPage(props: PageProps<"/[schoolId]/history">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const result = await serverGet<{ events: ConfigurationEvent[] }>(`/schools/${schoolId}/configuration-history`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status === "forbidden") return <Alert tone="warn">You do not have access to this school&apos;s history.</Alert>;
  if (result.status !== "ok") notFound();

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Configuration history</h1>
      <Section title="Recent changes" description="Who changed the school's settings, calendar, structure and subjects, newest first.">
        {result.data.events.length === 0 ? (
          <p className="text-sm text-foreground/70">Nothing has been changed yet.</p>
        ) : (
          <ol className="flex flex-col divide-y divide-foreground/10" aria-label="Changes">
            {result.data.events.map((event) => (
              <li key={event.id} className="py-2 text-sm first:pt-0 last:pb-0">
                <p>{describeConfigEvent(event)}</p>
                <p className="text-foreground/70">
                  {event.actor?.fullName ?? "The system"} · <Moment value={event.occurredAt} />
                </p>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </div>
  );
}
