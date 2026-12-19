import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { DocumentsPanel } from "@/components/registration/documents-panel";
import { RegistrationForm } from "@/components/registration/registration-form";
import { IdentifiersPanel } from "@/components/platform/identifiers-panel";
import { LifecyclePanel } from "@/components/platform/lifecycle-panel";
import { RecoveryAdministrator } from "@/components/platform/recovery-administrator";
import { AdminTransfer, type TransferView } from "@/components/school/admin-transfer";
import { ReviewActions } from "@/components/platform/review-actions";
import { Badge } from "@/components/ui/badge";
import { Alert, Section } from "@/components/ui/section";
import { EVENT_LABELS, formatDate, OWNERSHIP_TYPES, SCHOOL_TYPES, STAGES, stageTone } from "@/lib/labels";
import { getAccess, serverGet } from "@/lib/server-api";
import type { HistoryEvent, PlatformRegistration, Stage } from "@/lib/types";

export const metadata = { title: "School · Platform · School Management" };

export default function PlatformSchoolPage(props: PageProps<"/platform/schools/[id]">) {
  return (
    <Suspense fallback={<p className="text-sm">Loading…</p>}>
      <Content params={props.params} />
    </Suspense>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-foreground/60">{label}</dt>
      <dd className="text-sm">{children || "—"}</dd>
    </div>
  );
}

async function Content({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [result, history, access] = await Promise.all([
    serverGet<PlatformRegistration>(`/platform/registrations/${id}`),
    serverGet<{ events: HistoryEvent[] }>(`/platform/registrations/${id}/history`),
    getAccess(),
  ]);
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") notFound();
  const r = result.data;
  const held = new Set(access?.platform.permissions ?? []);
  const can = {
    review: held.has("platform.registrations.review"),
    approve: held.has("platform.registrations.approve"),
    manage: held.has("platform.registrations.manage"),
    schools: held.has("platform.schools.manage"),
  };

  // The recovery path: only once a school has a primary administrator.
  const transfer = can.schools && r.school ? await serverGet<TransferView>(`/platform/schools/${r.school.id}/admin-transfer`) : null;

  const stage: Stage = r.school?.status ?? r.status;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/platform/schools" className="text-sm underline">
          ← Schools and registrations
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{r.name ?? "Untitled registration"}</h1>
          <Badge tone={stageTone(stage)}>{STAGES[stage]}</Badge>
          {r.createdByPlatform && <Badge>Created by platform</Badge>}
        </div>
      </div>

      {r.possibleDuplicates.length > 0 && (
        <Alert tone="warn">
          <strong>Possible duplicates.</strong> These registrations share details with this one; check they are different
          schools.
          <ul className="mt-1 list-disc pl-5">
            {r.possibleDuplicates.map((d) => (
              <li key={d.id}>
                <Link href={`/platform/schools/${d.id}`} className="underline">
                  {d.name ?? "Untitled registration"}
                </Link>{" "}
                ({d.status.toLowerCase()}) — {d.because.join(", ")}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      <Section title="Decision">
        <ReviewActions registration={r} can={can} />
      </Section>

      {r.school && (
        <Section title="School" description="Lifecycle, setup and the primary administrator.">
          <LifecyclePanel registration={r} can={{ manage: can.schools, appoint: can.approve }} />
        </Section>
      )}

      {r.school && transfer?.status === "ok" && transfer.data.primaryAdministrator && (
        <>
          <AdminTransfer path={`/platform/schools/${r.school.id}/admin-transfer`} view={transfer.data} />
          <RecoveryAdministrator schoolId={r.school.id} />
        </>
      )}

      <Section title="Overview">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label="Type">{r.schoolType && SCHOOL_TYPES[r.schoolType]}</Fact>
          <Fact label="Ownership">{r.ownershipType && OWNERSHIP_TYPES[r.ownershipType]}</Fact>
          <Fact label="Country">{r.countryCode}</Fact>
          <Fact label="Location">{[r.addressLine, r.town, r.district, r.region].filter(Boolean).join(", ")}</Fact>
          <Fact label="Digital address">{r.digitalAddress}</Fact>
          <Fact label="Contact">{[r.schoolPhone, r.schoolEmail].filter(Boolean).join(" · ")}</Fact>
          <Fact label="Registrant">
            {[r.registrantName, r.registrantRole].filter(Boolean).join(", ")}
            {r.registrantEmail && <span className="block text-foreground/70">{r.registrantEmail}</span>}
            {r.registrantPhone && <span className="block text-foreground/70">{r.registrantPhone}</span>}
          </Fact>
          <Fact label="Proposed administrator">
            {r.adminName}
            {r.adminEmail && <span className="block text-foreground/70">{r.adminEmail}</span>}
          </Fact>
          <Fact label="Submitted">{formatDate(r.submittedAt)}</Fact>
          <Fact label="Reviewer">{r.reviewer?.fullName}</Fact>
          <Fact label="Decided">{r.decidedAt ? `${formatDate(r.decidedAt)}${r.decisionReason ? ` — ${r.decisionReason}` : ""}` : null}</Fact>
          <Fact label="Registrant account">{r.registrantAccount ? `${r.registrantAccount.fullName} (${r.registrantAccount.email})` : "None (platform-created)"}</Fact>
        </dl>
      </Section>

      <Section title="Registration numbers" description="Checked against the issuing body during review.">
        <IdentifiersPanel registration={r} canVerify={can.review} />
      </Section>

      <Section title="Verification documents">
        <DocumentsPanel
          registration={r}
          base={`/platform/registrations/${r.id}`}
          canUpload={can.manage && r.editable}
          canReview={can.review && r.status === "IN_REVIEW"}
        />
      </Section>

      {can.manage && r.editable && (
        <Section title="Edit details" description="Changes are recorded in the history under your name.">
          <RegistrationForm registration={r} base={`/platform/registrations/${r.id}`} />
        </Section>
      )}

      {r.submissions.length > 0 && (
        <Section title="Submissions">
          <ol className="flex flex-col gap-2 text-sm">
            {r.submissions.map((s) => (
              <li key={s.number}>
                #{s.number}, submitted {formatDate(s.submittedAt)}:{" "}
                <strong>{s.outcome === "PENDING" ? "awaiting decision" : s.outcome.toLowerCase()}</strong>
                {s.decidedAt ? ` on ${formatDate(s.decidedAt)}` : ""}
                {s.decisionReason ? ` — ${s.decisionReason}` : ""}
              </li>
            ))}
          </ol>
        </Section>
      )}

      <Section title="History" description="Everything recorded about this registration and school, newest first.">
        {history.status !== "ok" || history.data.events.length === 0 ? (
          <p className="text-sm text-foreground/70">No history.</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {history.data.events.map((e) => (
              <li key={e.id} className="border-l-2 border-foreground/20 pl-3 text-sm">
                <p>
                  <strong>{EVENT_LABELS[e.type] ?? e.type}</strong>
                  {e.actor ? ` by ${e.actor.fullName}` : ""}
                  {e.subject ? `, for ${e.subject.fullName}` : ""}
                </p>
                <p className="text-foreground/60">{formatDate(e.occurredAt)}</p>
                {e.metadata && Object.keys(e.metadata).length > 0 && (
                  <p className="mt-0.5 break-words text-foreground/70">{summarise(e.metadata)}</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </Section>
    </div>
  );
}

/** A short readable line from an event's metadata. */
function summarise(metadata: Record<string, unknown>): string {
  return Object.entries(metadata)
    .map(([key, value]) => {
      const text = Array.isArray(value) ? value.join(", ") : typeof value === "object" && value ? JSON.stringify(value) : String(value);
      return `${key.replace(/([A-Z])/g, " $1").toLowerCase()}: ${text}`;
    })
    .join(" · ");
}
