import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Moment } from "@/components/moment";
import { type Workflow, WorkflowEditor, type WorkflowVersion } from "@/components/procurement/workflow-editor";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { serverGet } from "@/lib/server-api";

export const metadata = { title: "Approval settings · School Management" };

export default function ApprovalSettingsPage(props: PageProps<"/[schoolId]/procurement/approval-settings">) {
  return (
    <main className="page">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

function Levels({ version }: { version: WorkflowVersion }) {
  return (
    <ol className="list-decimal pl-5 text-sm">
      {version.levels.map((l) => <li key={l.position}>{l.name}</li>)}
    </ol>
  );
}

async function Content({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const found = await serverGet<Workflow>(`/schools/${schoolId}/procurement/approval-workflow`);
  if (found.status === "unauthenticated") redirect("/login?reason=expired");
  if (found.status === "forbidden") return <Alert tone="warn">You do not have permission to set up procurement approval.</Alert>;
  if (found.status !== "ok") notFound();
  const { active, draft, previous } = found.data;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="page-title">Approval settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          The levels a procurement request passes, in order. Anyone with permission to approve requests may approve at any level, except their own request.
        </p>
      </div>

      <Section title="Active workflow">
        {active ? (
          <div className="flex flex-col gap-2">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone="good">Version {active.version}</Badge>
              <span className="text-muted-foreground">Activated <Moment value={active.activatedAt} /></span>
            </p>
            <Levels version={active} />
          </div>
        ) : (
          <Alert tone="warn">There is no active workflow, so requests cannot be submitted yet.</Alert>
        )}
      </Section>

      <Section title={draft ? `Draft version ${draft.version}` : active ? "Change the workflow" : "Create a workflow"}>
        <WorkflowEditor key={draft?.id ?? active?.id ?? "none"} schoolId={schoolId} workflow={found.data} />
      </Section>

      <Section title="Previous versions">
        {previous.length === 0 ? (
          <p className="text-sm text-muted-foreground">No earlier versions.</p>
        ) : (
          <ul aria-label="Previous versions" className="flex flex-col gap-4">
            {previous.map((v) => (
              <li key={v.id} className="flex flex-col gap-1">
                <p className="text-sm">
                  <span className="font-medium">Version {v.version}</span>
                  <span className="text-muted-foreground"> · activated <Moment value={v.activatedAt} /> · {v.requests} request(s) submitted under it</span>
                </p>
                <Levels version={v} />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
