import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SchoolsOverview } from "@/components/platform/schools-overview";
import { Section } from "@/components/ui/section";
import { EVENT_LABELS, formatDate } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import type { Dashboard } from "@/lib/types";

export const metadata = { title: "Platform dashboard · School Management" };

export default function PlatformDashboard({ searchParams }: PageProps<"/platform">) {
  return (
    <Suspense fallback={<p className="text-sm">Loading…</p>}>
      <Front searchParams={searchParams} />
    </Suspense>
  );
}

async function Front({ searchParams }: { searchParams: PageProps<"/platform">["searchParams"] }) {
  const { q, page } = await searchParams;
  return (
    <div className="flex flex-col gap-8">
      <SchoolsOverview q={typeof q === "string" ? q.slice(0, 100) : ""} page={Math.max(1, Number(page) || 1)} />
      <Content />
    </div>
  );
}

function Stat({ label, value, href }: { label: string; value: number; href?: string }) {
  const body = (
    <>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-sm text-foreground/70">{label}</p>
    </>
  );
  const box = "rounded-lg border border-foreground/15 p-4";
  return href ? (
    <Link href={href} className={`${box} hover:bg-foreground/5`}>
      {body}
    </Link>
  ) : (
    <div className={box}>{body}</div>
  );
}

async function Content() {
  const result = await serverGet<Dashboard>("/platform/dashboard");
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") {
    return <p className="text-sm text-foreground/70">You do not have access to the dashboard.</p>;
  }
  const d = result.data;
  const list = (stage: string) => `/platform/schools?stage=${stage}`;

  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-lg font-semibold">Registrations and activity</h2>

      <Section title="Needs attention">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Awaiting review" value={d.attention.awaitingReview} href={list("SUBMITTED")} />
          <Stat label="Documents awaiting review" value={d.attention.documentsAwaitingReview} />
          <Stat label="Schools without an administrator" value={d.attention.schoolsWithoutAdministrator} />
          <Stat label="Administrator invitations waiting" value={d.attention.invitationsPending} />
        </div>
        {d.attention.oldestWaiting && (
          <p className="mt-3 text-sm">
            Longest waiting:{" "}
            <Link href={`/platform/schools/${d.attention.oldestWaiting.id}`} className="underline">
              {d.attention.oldestWaiting.name ?? "Untitled registration"}
            </Link>
            , submitted {formatDate(d.attention.oldestWaiting.submittedAt)}.
          </p>
        )}
        {d.attention.invitationsExpired > 0 && (
          <p className="mt-1 text-sm text-foreground/70">{d.attention.invitationsExpired} invitation(s) have expired; appoint again to issue a new one.</p>
        )}
      </Section>

      <Section title="Registrations">
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Drafts" value={d.registrations.draft} href={list("DRAFT")} />
          <Stat label="Submitted" value={d.registrations.submitted} href={list("SUBMITTED")} />
          <Stat label="In review" value={d.registrations.inReview} href={list("IN_REVIEW")} />
          <Stat label="Returned" value={d.registrations.returned} href={list("RETURNED")} />
          <Stat label="Rejected" value={d.registrations.rejected} href={list("REJECTED")} />
          <Stat label="Approved" value={d.registrations.approved} />
        </div>
        <p className="mt-3 text-sm text-foreground/70">
          Last 30 days: {d.last30Days.submissions} submitted, {d.last30Days.approvals} approved, {d.last30Days.rejections} rejected.
        </p>
      </Section>

      <Section title="Schools">
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Stat label="All schools" value={d.schools.total} />
          <Stat label="Approved" value={d.schools.approved} href={list("APPROVED")} />
          <Stat label="Setup in progress" value={d.schools.setupInProgress} href={list("SETUP_IN_PROGRESS")} />
          <Stat label="Operational" value={d.schools.operational} href={list("OPERATIONAL")} />
          <Stat label="Suspended" value={d.schools.suspended} href={list("SUSPENDED")} />
        </div>
      </Section>

      <Section title="Recent activity">
        {d.recentActivity.length === 0 ? (
          <p className="text-sm text-foreground/70">Nothing yet.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.recentActivity.map((e) => (
              <li key={e.id} className="flex flex-wrap justify-between gap-2">
                <span>
                  {e.registrationId ? (
                    <Link href={`/platform/schools/${e.registrationId}`} className="underline">
                      {EVENT_LABELS[e.type] ?? e.type}
                    </Link>
                  ) : (
                    (EVENT_LABELS[e.type] ?? e.type)
                  )}
                  {e.schoolName ? ` · ${e.schoolName}` : ""}
                  {e.actor ? ` · ${e.actor}` : ""}
                </span>
                <span className="text-foreground/60">{formatDate(e.occurredAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
