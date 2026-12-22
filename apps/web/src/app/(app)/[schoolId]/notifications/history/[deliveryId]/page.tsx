import { Breadcrumb } from "@/components/ui/breadcrumb";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { DeliveryActions } from "@/components/notifications/delivery-actions";
import { CHANNEL_LABELS, REASON_LABELS, STATUS_LABELS, statusTone, type DeliveryDetail } from "@/components/notifications/types";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import { Moment } from "@/components/moment";

export const metadata = { title: "Delivery · School Management" };

export default function DeliveryPage(props: PageProps<"/[schoolId]/notifications/history/[deliveryId]">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string; deliveryId: string }> }) {
  const { schoolId, deliveryId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.notifications.history.read")) return <Alert tone="warn">You do not have access to delivery history.</Alert>;
  const result = await serverGet<DeliveryDetail>(`/schools/${schoolId}/notifications/deliveries/${encodeURIComponent(deliveryId)}`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") notFound();
  const d = result.data;
  const reason = d.skipReason ?? d.failureCategory;
  const facts: [string, React.ReactNode][] = [
    ["Recipient", d.recipientName], ["Channel", CHANNEL_LABELS[d.channel]], ["Address", d.destinationHint], ["Created", <Moment key="created" value={d.createdAt} />], ["Attempts", String(d.attempts)],
    ["Last attempt", d.lastAttemptAt && <Moment value={d.lastAttemptAt} />], ["Next attempt", d.nextAttemptAt && <Moment value={d.nextAttemptAt} />], ["Sent", d.sentAt && <Moment value={d.sentAt} />],
    ["Delivery confirmed", d.deliveredAt && <Moment value={d.deliveredAt} />], ["Provider", d.provider], ["Provider reference", d.providerReference], ["Template version", d.templateVersion ? String(d.templateVersion) : "Built-in"],
    ["Reason", reason && `${REASON_LABELS[reason] ?? reason}${d.failureDetail ? ` (${d.failureDetail})` : ""}`],
  ];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Breadcrumb items={[{ label: "Delivery history", href: `/${schoolId}/notifications/history` }, { label: d.eventLabel }]} />
        <h1 className="mt-2 page-title">{d.eventLabel}</h1>
        <p className="mt-1 flex items-center gap-3 text-sm"><Badge tone={statusTone(d.status)}>{STATUS_LABELS[d.status]}</Badge></p>
      </div>
      {can.has("school.notifications.retry") && <DeliveryActions schoolId={schoolId} id={d.id} retryable={d.retryable} cancellable={d.cancellable} />}
      <Section title="Details">
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
          {facts.filter(([, v]) => v).map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd>{v}</dd></div>)}
        </dl>
      </Section>
      <Section title="Message">
        {!d.content ? <p className="text-sm text-muted-foreground">You may not read the records this message came from, so its text is hidden.</p> : (
          <div className="text-sm"><p className="font-medium">{d.content.subject}</p><p className="whitespace-pre-line">{d.content.body ?? "The text is no longer kept."}</p></div>
        )}
      </Section>
      <Section title="Attempts">
        {d.history.length === 0 ? <p className="text-sm text-muted-foreground">No attempt has been made.</p> : (
          <ol aria-label="Attempts" className="divide-y divide-border text-sm">
            {d.history.map((a, i) => <li key={i} className="py-2">Attempt {i + 1} · <Moment value={a.finishedAt} /> · {a.outcome.toLowerCase().replaceAll("_", " ")}{a.failureCategory && ` · ${REASON_LABELS[a.failureCategory] ?? a.failureCategory}`}{a.detail && ` (${a.detail})`}</li>)}
          </ol>
        )}
      </Section>
    </div>
  );
}
