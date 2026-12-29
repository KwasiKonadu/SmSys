import { Suspense } from "react";
import { MESSAGES } from "@/components/notifications/types";
import { Alert, Section } from "@/components/ui/section";
import { schoolPermissions } from "@/lib/school";

export const metadata = { title: "Notifications · School Management" };

export default function DashboardPage(props: PageProps<"/[schoolId]/notifications">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}><Content params={props.params} /></Suspense>
    </main>
  );
}


async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const can = await schoolPermissions(schoolId);
  if (!can.has("school.notifications.read")) return <Alert tone="warn">You do not have access to messaging.</Alert>;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">Messaging</h1>
        <p className="mt-1 text-sm text-muted-foreground">These messages go out by themselves.</p>
      </div>
      <Section title="What is sent">
        <div className="table-card">
          <table aria-label="Messages" className="w-full text-left text-sm">
            <thead><tr><th>Message</th><th>Sent when</th><th>Goes to</th></tr></thead>
            <tbody>{MESSAGES.map((m) => <tr key={m.type}><td className="font-medium">{m.label}</td><td>{m.when}</td><td>{m.to}</td></tr>)}</tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}
