import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Pager } from "@/components/notifications/pager";
import { CHANNEL_LABELS, REASON_LABELS, STATUS_LABELS, statusTone, type DeliveryRow } from "@/components/notifications/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";
import { Moment } from "@/components/moment";

export const metadata = { title: "Delivery history · School Management" };

type Search = Promise<Record<string, string | string[] | undefined>>;
const FILTERS = ["eventType", "recipient", "channel", "status", "from", "to"] as const;

export default function HistoryPage(props: PageProps<"/[schoolId]/notifications/history">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} search={props.searchParams} /></Suspense>
    </main>
  );
}

async function Content({ params, search }: { params: Promise<{ schoolId: string }>; search: Search }) {
  const [{ schoolId }, q] = await Promise.all([params, search]);
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.notifications.history.read")) return <Alert tone="warn">You do not have access to delivery history.</Alert>;
  const filters = new URLSearchParams();
  for (const key of FILTERS) if (typeof q[key] === "string" && q[key]) filters.set(key, q[key]);
  const page = Math.max(1, Number(q.page) || 1);
  const result = await serverGet<{ items: DeliveryRow[]; total: number; page: number; pageSize: number }>(`/schools/${schoolId}/notifications/activity?${filters}&page=${page}`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") notFound();
  const { data } = result;
  const base = `/schools/${schoolId}/notifications/history`;
  const value = (key: string) => filters.get(key) ?? "";

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Delivery history</h1>
      <form method="get" action={base} aria-label="Filters" className="grid items-end gap-3 sm:grid-cols-3">
        <TextField id="recipient" name="recipient" label="Recipient name" defaultValue={value("recipient")} />
        <SelectField id="channel" name="channel" label="Channel" placeholder="Any" options={CHANNEL_LABELS} defaultValue={value("channel")} />
        <SelectField id="status" name="status" label="Status" placeholder="Any" options={STATUS_LABELS} defaultValue={value("status")} />
        <TextField id="from" name="from" type="date" label="From" defaultValue={value("from")} />
        <TextField id="to" name="to" type="date" label="To" defaultValue={value("to")} />
        <TextField id="eventType" name="eventType" label="Event code" hint="For example attendance.absent" defaultValue={value("eventType")} />
        <div><Button type="submit" variant="secondary">Apply filters</Button></div>
      </form>
      <Section title="Deliveries" description={`${data.total} in total, newest first.`}>
        {data.items.length === 0 ? <p className="text-sm text-foreground/70">No deliveries match.</p> : (
          <table aria-label="Deliveries" className="w-full text-left text-sm">
            <thead><tr><th className="py-2 font-medium">Created</th><th className="py-2 font-medium">Event</th><th className="py-2 font-medium">Recipient</th><th className="py-2 font-medium">Channel</th><th className="py-2 font-medium">Status</th><th /></tr></thead>
            <tbody className="divide-y divide-foreground/10">
              {data.items.map((d) => (
                <tr key={d.id}>
                  <td className="py-2"><Moment value={d.createdAt} /></td><td className="py-2">{d.eventLabel}</td><td className="py-2">{d.recipientName}</td><td className="py-2">{CHANNEL_LABELS[d.channel]}</td>
                  <td className="py-2"><Badge tone={statusTone(d.status)}>{STATUS_LABELS[d.status]}</Badge>{(d.skipReason ?? d.failureCategory) && <span className="block text-foreground/70">{REASON_LABELS[(d.skipReason ?? d.failureCategory)!] ?? "See details"}</span>}</td>
                  <td className="py-2"><Link className="underline" href={`${base}/${d.id}`}>Details</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Pager page={data.page} pageSize={data.pageSize} total={data.total} href={(p) => `${base}?${filters}&page=${p}`} />
      </Section>
    </div>
  );
}
