import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { CHANNEL_LABELS, STATUS_LABELS, type Stats } from "@/components/notifications/types";
import { Alert, Section } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Notifications · School Management" };

export default function DashboardPage(props: PageProps<"/[schoolId]/notifications">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}

const linkButton = "inline-flex h-10 items-center rounded-md border border-foreground/20 px-4 text-sm font-medium hover:bg-foreground/5";

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const can = await schoolPermissions(schoolId);
  const config = can.has("school.notifications.read");
  const history = can.has("school.notifications.history.read");
  const contacts = can.has("school.notifications.preferences.manage");
  if (!config && !history && !contacts) return <Alert tone="warn">You do not have access to notification administration.</Alert>;
  const stats = history ? await serverGet<Stats>(`/schools/${schoolId}/notifications/stats`) : null;
  if (stats?.status === "unauthenticated") redirect("/login?reason=expired");
  if (stats && stats.status !== "ok") notFound();
  const base = `/schools/${schoolId}/notifications`;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Notification administration</h1>
        <p className="mt-1 text-sm text-foreground/70">A message is only “sent” once a provider has accepted it.</p>
      </div>
      <nav aria-label="Notification sections" className="flex flex-wrap gap-2">
        {config && <Link className={linkButton} href={`${base}/rules`}>Events and recipients</Link>}
        {config && <Link className={linkButton} href={`${base}/templates`}>Templates</Link>}
        {contacts && <Link className={linkButton} href={`${base}/contacts`}>Contact preferences</Link>}
        {history && <Link className={linkButton} href={`${base}/history`}>Delivery history</Link>}
        {history && <Link className={linkButton} href={`${base}/history?status=FAILED`}>Failed deliveries</Link>}
      </nav>
      {stats?.status === "ok" && (
        <>
          <Section title="Channels">
            <ul className="text-sm" aria-label="Channels">
              {stats.data.channels.map((c) => <li key={c.channel}>{CHANNEL_LABELS[c.channel]}: {c.available ? "available" : "not set up — messages are recorded as skipped"}</li>)}
            </ul>
          </Section>
          <Section title="Deliveries">
            {stats.data.events.PENDING ? <p className="mb-2 text-sm">{stats.data.events.PENDING} event(s) waiting to be processed.</p> : null}
            {stats.data.events.FAILED ? <Alert tone="error">{stats.data.events.FAILED} event(s) could not be processed. Contact system support.</Alert> : null}
            {stats.data.deliveries.length === 0 ? <p className="text-sm text-foreground/70">Nothing has been sent yet.</p> : (
              <table aria-label="Delivery statistics" className="w-full text-left text-sm">
                <thead><tr><th className="py-2 font-medium">Channel</th><th className="py-2 font-medium">Status</th><th className="py-2 font-medium">Count</th></tr></thead>
                <tbody className="divide-y divide-foreground/10">
                  {stats.data.deliveries.map((d) => <tr key={`${d.channel}${d.status}`}><td className="py-1">{CHANNEL_LABELS[d.channel]}</td><td className="py-1">{STATUS_LABELS[d.status]}</td><td className="py-1">{d.count}</td></tr>)}
                </tbody>
              </table>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
