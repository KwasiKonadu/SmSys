import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { DocumentsPanel } from "@/components/registration/documents-panel";
import { RegistrationForm } from "@/components/registration/registration-form";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { formatDate, STAGES, stageTone } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import type { Registration, Stage } from "@/lib/types";

export const metadata = { title: "School registration · School Management" };

export default function RegistrationPage(props: PageProps<"/registrations/[id]">) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-8">
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <Content params={props.params} />
      </Suspense>
    </main>
  );
}

const GUIDANCE: Record<string, string> = {
  DRAFT: "Complete the details, add any documents you have, then submit the registration for verification.",
  SUBMITTED: "Submitted. The platform team will review it. You will not be able to change it unless it is returned to you.",
  IN_REVIEW: "The platform team is reviewing your registration.",
  RETURNED: "The platform team asked for corrections. Update what they describe, then resubmit.",
  REJECTED: "This registration was rejected. You can start a new registration if the reason has been resolved.",
  APPROVED: "This registration was approved.",
};

async function Content({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await serverGet<Registration>(`/registrations/${id}`);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") notFound();
  const registration = result.data;

  const stage: Stage = registration.status;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{registration.name ?? "Untitled registration"}</h1>
          <Badge tone={stageTone(stage)}>{STAGES[stage]}</Badge>
        </div>
        <p className="mt-1 text-sm text-foreground/70">{GUIDANCE[registration.status]}</p>
      </div>

      {registration.status === "RETURNED" && registration.decisionReason && (
        <Alert tone="warn">
          <strong>Corrections needed:</strong> {registration.decisionReason}
        </Alert>
      )}
      {registration.status === "REJECTED" && registration.decisionReason && (
        <Alert tone="error">
          <strong>Reason:</strong> {registration.decisionReason}
        </Alert>
      )}
      {registration.status === "APPROVED" && (
        <Alert tone="good">
          Approved. The platform team has appointed the school&apos;s primary administrator. If that
          is you, the school now appears on your home page.
        </Alert>
      )}

      <Section title="Details">
        <RegistrationForm registration={registration} base={`/registrations/${registration.id}`} />
      </Section>

      <Section title="Documents" description="Required documents must be uploaded before you can submit.">
        <DocumentsPanel
          registration={registration}
          base={`/registrations/${registration.id}`}
          canUpload={registration.editable}
          canReview={false}
        />
      </Section>

      {registration.submissions.length > 0 && (
        <Section title="Verification history">
          <ol className="flex flex-col gap-2 text-sm">
            {registration.submissions.map((s) => (
              <li key={s.number}>
                Submission {s.number}, {formatDate(s.submittedAt)}:{" "}
                <strong>{s.outcome === "PENDING" ? "waiting for a decision" : s.outcome.toLowerCase()}</strong>
                {s.decisionReason ? ` — ${s.decisionReason}` : ""}
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
  );
}
