import Link from "next/link";
import { redirect } from "next/navigation";
import { Stat } from "@/components/reporting/widgets";
import { Section } from "@/components/ui/section";
import { EVENT_LABELS, formatDate } from "@/lib/labels";
import { serverGet } from "@/lib/server-api";
import type { Dashboard } from "@/lib/types";

/** The review queue, registrations by stage, schools by status and recent activity. */
export async function PlatformDashboardSections() {
  const result = await serverGet<Dashboard>("/platform/dashboard");
  if (result.status === "unauthenticated") redirect("/login?reason=expired");
  if (result.status !== "ok") {
    return <p className="text-sm text-muted-foreground">You do not have access to the dashboard.</p>;
  }
  const d = result.data;
  const list = (stage: string) => `/platform/schools?stage=${stage}`;
  const schools = (status: string) => `/platform?status=${status}`;

  return (
    <div className="flex flex-col gap-6">
      <Section title="Needs attention">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Awaiting review" value={d.attention.awaitingReview} href={list("SUBMITTED")} wholeCard />
          <Stat label="Documents awaiting review" value={d.attention.documentsAwaitingReview} />
          <Stat label="Schools without an administrator" value={d.attention.schoolsWithoutAdministrator} />
          <Stat label="Administrator invitations waiting" value={d.attention.invitationsPending} />
        </dl>
        {d.attention.oldestWaiting && (
          <p className="mt-3 text-sm">
            Longest waiting:{" "}
            <Link href={`/platform/schools/${d.attention.oldestWaiting.id}`} className="link">
              {d.attention.oldestWaiting.name ?? "Untitled registration"}
            </Link>
            , submitted {formatDate(d.attention.oldestWaiting.submittedAt)}.
          </p>
        )}
        {d.attention.invitationsExpired > 0 && (
          <p className="mt-1 text-sm text-muted-foreground">{d.attention.invitationsExpired} invitation(s) have expired; appoint again to issue a new one.</p>
        )}
      </Section>

      <Section title="Registrations">
        <dl className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Drafts" value={d.registrations.draft} href={list("DRAFT")} wholeCard />
          <Stat label="Submitted" value={d.registrations.submitted} href={list("SUBMITTED")} wholeCard />
          <Stat label="In review" value={d.registrations.inReview} href={list("IN_REVIEW")} wholeCard />
          <Stat label="Returned" value={d.registrations.returned} href={list("RETURNED")} wholeCard />
          <Stat label="Rejected" value={d.registrations.rejected} href={list("REJECTED")} wholeCard />
          <Stat label="Approved" value={d.registrations.approved} />
        </dl>
        <p className="mt-3 text-sm text-muted-foreground">
          Last 30 days: {d.last30Days.submissions} submitted, {d.last30Days.approvals} approved, {d.last30Days.rejections} rejected.
        </p>
      </Section>

      <Section title="Schools">
        <dl className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Stat label="All schools" value={d.schools.total} />
          <Stat label="Approved" value={d.schools.approved} href={schools("APPROVED")} wholeCard />
          <Stat label="Setup in progress" value={d.schools.setupInProgress} href={schools("SETUP_IN_PROGRESS")} wholeCard />
          <Stat label="Operational" value={d.schools.operational} href={schools("OPERATIONAL")} wholeCard />
          <Stat label="Suspended" value={d.schools.suspended} href={schools("SUSPENDED")} wholeCard />
        </dl>
      </Section>

      <Section title="Recent activity">
        {d.recentActivity.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {d.recentActivity.map((e) => (
              <li key={e.id} className="flex flex-wrap justify-between gap-2">
                <span>
                  {e.registrationId ? (
                    <Link href={`/platform/schools/${e.registrationId}`} className="link">
                      {EVENT_LABELS[e.type] ?? e.type}
                    </Link>
                  ) : (
                    (EVENT_LABELS[e.type] ?? e.type)
                  )}
                  {e.schoolName ? ` · ${e.schoolName}` : ""}
                  {e.actor ? ` · ${e.actor}` : ""}
                </span>
                <span className="text-muted-foreground">{formatDate(e.occurredAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
