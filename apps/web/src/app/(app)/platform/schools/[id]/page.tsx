import { Breadcrumb } from "@/components/ui/breadcrumb";
import { GraduationCap, History, LayoutGrid, Mail, MapPin, Pencil, Phone, Settings, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { CurrentSection } from "@/components/shell/section-tabs";
import { SchoolUrl } from "@/components/platform/school-url";
import { Stat, Stats } from "@/components/reporting/widgets";
import { DetailRow } from "@/components/ui/detail-row";
import { ProfileTabs } from "@/components/ui/profile-tabs";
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
  const name = r.name ?? "Untitled registration";
  const initials = (r.name ?? "?").split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase();
  const location = [r.addressLine, r.town, r.district, r.region].filter(Boolean).join(", ");
  const person = (who: string | null | undefined, ...more: (string | null | undefined)[]) =>
    who || more.some(Boolean) ? (
      <>
        {who}
        {more.filter(Boolean).map((line) => (
          <span key={line} className="block text-muted-foreground">
            {line}
          </span>
        ))}
      </>
    ) : null;
  const administrator = r.school?.primaryAdministrator;
  const setup = r.school?.setup.items ?? [];
  const events = history.status === "ok" ? history.data.events : [];
  const contacts = [
    { icon: Phone, text: r.schoolPhone },
    { icon: Mail, text: r.schoolEmail },
    { icon: MapPin, text: [r.town, r.region, r.countryCode].filter(Boolean).join(", ") },
    { icon: GraduationCap, text: r.schoolType && SCHOOL_TYPES[r.schoolType] },
  ].filter((c) => c.text);
  const icon = "h-4 w-4";

  const summary = (
    <>
      <div aria-hidden className="h-20 bg-linear-to-r from-[#4776e6] to-[#8e54e9]" />
      <div className="flex flex-col gap-3 px-4 pb-4 md:flex-row md:items-start md:gap-4 md:px-6">
        <span aria-hidden className="relative -mt-12 flex h-32 w-32 shrink-0 items-center justify-center rounded-2xl border-4 border-white bg-navy-50 text-4xl font-semibold text-navy-800 shadow-sm">
          {initials}
        </span>
        <div className="min-w-0 flex-1 md:pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="page-title">{name}</h1>
            <Badge tone={stageTone(stage)}>{STAGES[stage]}</Badge>
            {r.createdByPlatform && <Badge>Created by platform</Badge>}
          </div>
          {contacts.length > 0 && (
            <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              {contacts.map(({ icon: Icon, text }) => (
                <li key={text} className="flex items-center gap-1.5">
                  <Icon aria-hidden className="h-3.5 w-3.5" />
                  {text}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2.5">
            {r.school ? <SchoolUrl slug={r.school.slug} /> : <p className="text-sm text-muted-foreground">It gets a web address once approved.</p>}
          </div>
        </div>
      </div>
    </>
  );

  const notice = (
    <>
      {r.possibleDuplicates.length > 0 && (
        <Alert tone="warn">
          <strong>Possible duplicates.</strong> These registrations share details with this one; check they are different
          schools.
          <ul className="mt-1 list-disc pl-5">
            {r.possibleDuplicates.map((d) => (
              <li key={d.id}>
                <Link href={`/platform/schools/${d.id}`} className="link">
                  {d.name ?? "Untitled registration"}
                </Link>{" "}
                ({d.status.toLowerCase()}) — {d.because.join(", ")}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      {/* Out of sight once approved, unless there is something to show, such as a new invitation link. */}
      <div className="has-[[data-quiet]:only-child]:hidden">
        <Section title="Decision">
          <ReviewActions registration={r} can={can} />
        </Section>
      </div>
    </>
  );

  const overview = (
    <>
      <Stats>
        <Stat label="Documents" value={r.documents.length} />
        <Stat label="Registration numbers" value={r.identifiers.length} />
        <Stat label="Submissions" value={r.submissions.length} />
        {r.school ? (
          <Stat label="Setup steps done" value={`${setup.filter((i) => i.complete).length} of ${setup.length}`} />
        ) : (
          <Stat label="Submitted" value={r.submittedAt ? formatDate(r.submittedAt) : "Not yet"} />
        )}
      </Stats>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Section title="School details">
          <dl>
            <DetailRow label="Type">{r.schoolType && SCHOOL_TYPES[r.schoolType]}</DetailRow>
            <DetailRow label="Ownership">{r.ownershipType && OWNERSHIP_TYPES[r.ownershipType]}</DetailRow>
            <DetailRow label="Country">{r.countryCode}</DetailRow>
            <DetailRow label="Location">{location}</DetailRow>
            <DetailRow label="Digital address">{r.digitalAddress}</DetailRow>
            <DetailRow label="Phone">{r.schoolPhone}</DetailRow>
            <DetailRow label="Email">{r.schoolEmail}</DetailRow>
          </dl>
        </Section>

        <div className="flex flex-col gap-4">
          <Section title="People">
            <dl>
              {r.school && <DetailRow label="Administrator">{administrator && person(administrator.fullName, administrator.email)}</DetailRow>}
              <DetailRow label="Proposed administrator">{person(r.adminName, r.adminEmail)}</DetailRow>
              <DetailRow label="Registrant">{person([r.registrantName, r.registrantRole].filter(Boolean).join(", "), r.registrantEmail, r.registrantPhone)}</DetailRow>
              <DetailRow label="Registrant account">{r.registrantAccount ? `${r.registrantAccount.fullName} (${r.registrantAccount.email})` : "None (platform-created)"}</DetailRow>
            </dl>
          </Section>

          <Section title="Review">
            <dl>
              <DetailRow label="Submitted">{r.submittedAt && formatDate(r.submittedAt)}</DetailRow>
              <DetailRow label="Reviewer">{r.reviewer?.fullName}</DetailRow>
              <DetailRow label="Decided">{r.decidedAt ? `${formatDate(r.decidedAt)}${r.decisionReason ? ` — ${r.decisionReason}` : ""}` : null}</DetailRow>
            </dl>
          </Section>
        </div>
      </div>
    </>
  );

  const verification = (
    <>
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
    </>
  );

  const administration = r.school && (
    <>
      <Section title="School" description="Lifecycle, setup and the primary administrator.">
        <LifecyclePanel registration={r} can={{ manage: can.schools, appoint: can.approve }} />
      </Section>
      {transfer?.status === "ok" && transfer.data.primaryAdministrator && (
        <>
          <AdminTransfer path={`/platform/schools/${r.school.id}/admin-transfer`} view={transfer.data} />
          <RecoveryAdministrator schoolId={r.school.id} />
        </>
      )}
    </>
  );

  const past = (
    <>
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
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">No history.</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {events.map((e) => (
              <li key={e.id} className="border-l-2 border-input pl-3 text-sm">
                <p>
                  <strong>{EVENT_LABELS[e.type] ?? e.type}</strong>
                  {e.actor ? ` by ${e.actor.fullName}` : ""}
                  {e.subject ? `, for ${e.subject.fullName}` : ""}
                </p>
                <p className="text-muted-foreground">{formatDate(e.occurredAt)}</p>
                {e.metadata && Object.keys(e.metadata).length > 0 && (
                  <p className="mt-0.5 break-words text-muted-foreground">{summarise(e.metadata)}</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </Section>
    </>
  );

  const editForm = (
    <Section title="Edit details" description="Changes are recorded in the history under your name.">
      <RegistrationForm registration={r} base={`/platform/registrations/${r.id}`} />
    </Section>
  );
  const editable = can.manage && r.editable;
  // A draft being filled in needs its documents and its form together, so they share the first tab.
  const completing = editable && r.status === "DRAFT";
  const editTab = editable && { key: "edit", label: "Edit details", icon: <Pencil aria-hidden className={icon} />, content: completing ? <>{verification}{editForm}</> : editForm };

  const tabs = [
    completing && editTab,
    { key: "overview", label: "Overview", icon: <LayoutGrid aria-hidden className={icon} />, content: overview },
    !completing && { key: "verification", label: "Verification", icon: <ShieldCheck aria-hidden className={icon} />, content: verification },
    administration && { key: "administration", label: "Administration", icon: <Settings aria-hidden className={icon} />, content: administration },
    !completing && editTab,
    { key: "history", label: "History", icon: <History aria-hidden className={icon} />, content: past },
  ].filter((tab) => !!tab);

  return (
    <div className="flex flex-col gap-4">
      <Breadcrumb items={[r.school ? { label: "Schools", href: "/platform" } : { label: "Registrations", href: "/platform/schools" }, { label: name }]} />
      {r.school && <CurrentSection href="/platform" />}
      {/* Keyed, so moving to another registration starts on its overview. */}
      <ProfileTabs key={r.id} label="School profile" summary={summary} notice={notice} tabs={tabs} />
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
