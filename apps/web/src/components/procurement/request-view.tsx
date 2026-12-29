import { notFound, redirect } from "next/navigation";
import { Moment } from "@/components/moment";
import { AddLine, ApproveRequest, CancelRequest, EditDetails, LineActions, RejectRequest, SubmitRequest } from "@/components/procurement/request-panels";
import { RequestHistory, SentNotices } from "@/components/procurement/request-history";
import { PRIORITY, type ProcurementRequest, type RequestOptions, type SentNotice, statusLabel, statusToneOf } from "@/components/procurement/request-types";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Alert, Section } from "@/components/ui/section";
import { dateOnly, formatMoney } from "@/lib/labels";
import { schoolPermissions } from "@/lib/school";
import { serverGet } from "@/lib/server-api";

/**
 * One request, for whoever may see it. The requester edits and submits a draft; approvers decide a submitted one.
 * `from` is the list the person came through.
 */
const LISTS = { requests: "My requests", approvals: "Approvals", all: "All requests" };

export async function RequestView({ params, from }: { params: Promise<{ schoolId: string; requestId: string }>; from: keyof typeof LISTS }) {
  const { schoolId, requestId } = await params;
  const api = `/schools/${schoolId}/procurement`;
  const can = await schoolPermissions(schoolId);
  const create = can.has("school.procurement.requests.create");
  const [found, options, sent] = await Promise.all([
    serverGet<ProcurementRequest>(`${api}/requests/${requestId}`),
    create ? serverGet<RequestOptions>(`${api}/request-options`) : null,
    can.has("school.notifications.history.read") ? serverGet<{ items: SentNotice[] }>(`${api}/requests/${requestId}/notifications`) : null,
  ]);
  if (found.status === "unauthenticated") redirect("/login?reason=expired");
  if (found.status === "forbidden") return <Alert tone="warn">You do not have access to procurement requests in this school.</Alert>;
  if (found.status !== "ok") notFound();
  const request = found.data;
  const draft = request.status === "DRAFT";
  const may = options?.status === "ok" ? options.data : null;
  /** Editing and submitting need one's own draft and still being entitled to raise it. */
  const edit = draft && request.mine && may?.eligible ? may : null;
  const shared = { schoolId, request };
  const unavailable = request.lines.filter((l) => l.unavailable);
  const money = (amount: string | null) => (amount ? formatMoney(amount, request.currency) : "—");
  const { totals } = request;
  // A link from a message opens here whoever follows it; someone else's request is not one of "my requests".
  const list = from === "requests" && !request.mine ? "all" : from;

  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb items={[{ label: LISTS[list], href: `/${schoolId}/procurement/${list}` }, { label: request.reference }]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="page-title">{request.reference}</h1>
          <Badge tone={statusToneOf(request)}>{statusLabel(request)}</Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          {edit && <EditDetails {...shared} slug={schoolId} departments={edit.departments} />}
          {request.actions.cancel && <CancelRequest {...shared} />}
          {edit && <SubmitRequest {...shared} />}
          {request.actions.reject && <RejectRequest {...shared} />}
          {request.actions.approve && <ApproveRequest {...shared} />}
        </div>
      </div>

      {draft && request.mine && may && !may.eligible && <Alert tone="warn">{may.message}</Alert>}
      {draft && !request.mine && <Alert tone="info">This is {request.requester}&apos;s draft. Only they can change or submit it.</Alert>}
      {request.blockedReason && <Alert tone="warn">{request.blockedReason}</Alert>}
      {unavailable.length > 0 && (
        <Alert tone="warn">{unavailable.length} item(s) can no longer be requested. Remove or replace them before submitting.</Alert>
      )}
      {request.status === "SUBMITTED" && request.approval && (
        <Alert tone="info">Waiting at approval level {request.approval.level} of {request.approval.levels}: {request.approval.levelName}. It can no longer be edited.</Alert>
      )}
      {request.status === "APPROVED" && <Alert tone="good">Approved at every level.</Alert>}
      {request.status === "REJECTED" && <Alert tone="error">Rejected: {request.steps.find((s) => s.decision?.decision === "REJECTED")?.decision?.comment}</Alert>}
      {request.status === "CANCELLED" && (
        <Alert tone="info">
          This request was cancelled. Raise a new one if you still need these things.
          {request.cancellation?.reason && <span className="block">Reason: {request.cancellation.reason}</span>}
        </Alert>
      )}

      <Section title="Request summary">
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <Detail term="Requester">{request.requester}</Detail>
          <Detail term="Department">{request.department?.name ?? "—"}</Detail>
          <Detail term="Request date"><Moment value={request.createdAt} /></Detail>
          <Detail term="Needed by">{request.neededBy ? dateOnly(request.neededBy) : "—"}</Detail>
          <Detail term="Priority">{PRIORITY[request.priority]}</Detail>
          {request.submittedAt && <Detail term="Submitted"><Moment value={request.submittedAt} /></Detail>}
          <Detail term="Reason">{request.reason}</Detail>
          <Detail term="Estimated total">
            {money(totals.estimatedTotal)}
            {totals.estimatedLines < totals.lineCount && totals.estimatedLines > 0 && ` (estimates given for ${totals.estimatedLines} of ${totals.lineCount} items)`}
          </Detail>
          {request.approval && (
            <Detail term={request.status === "SUBMITTED" ? "Current approval level" : "Approval level reached"}>
              {request.approval.level} of {request.approval.levels}: {request.approval.levelName}
            </Detail>
          )}
          <Detail term="Last activity"><Moment value={request.lastActivityAt} /></Detail>
          {request.completedAt && <Detail term="Completed"><Moment value={request.completedAt} /></Detail>}
        </dl>
      </Section>

      {request.submittedAt && <Progress request={request} />}

      <section aria-label="Items requested" className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Items requested</h2>
        {edit && (
          <div className="data-toolbar">
            <div className="toolbar-actions"><AddLine {...shared} items={edit.items} units={edit.units} /></div>
          </div>
        )}
        {request.lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">No items yet. A request needs at least one before it can be submitted.</p>
        ) : (
          <div className="table-card">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Items requested</caption>
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  {["Item", "Quantity", "Unit", "Est. unit cost", "Est. total"].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}
                  {edit && <th scope="col" className="px-3 py-2 text-right font-medium">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {request.lines.map((line) => (
                  <tr key={line.id}>
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      <span className="flex flex-wrap items-center gap-2">
                        {line.description}
                        {!line.itemId && <Badge tone="neutral">Not in catalogue</Badge>}
                        {line.unavailable && <Badge tone="warn">Unavailable</Badge>}
                      </span>
                      {line.specifications && <span className="block whitespace-pre-line text-xs font-normal text-muted-foreground">{line.specifications}</span>}
                      {line.unavailable && <span className="block text-xs font-normal text-destructive">{line.unavailable}</span>}
                    </th>
                    <td className="px-3 py-2">{line.quantity}</td>
                    <td className="px-3 py-2">{line.unit}</td>
                    <td className="px-3 py-2">{money(line.estimatedUnitCost)}</td>
                    <td className="px-3 py-2">{money(line.estimatedTotal)}</td>
                    {edit && <td className="px-3 py-2"><LineActions {...shared} line={line} items={edit.items} units={edit.units} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <RequestHistory request={request} />
      {sent?.status === "ok" && request.submittedAt && <SentNotices items={sent.data.items} />}
    </div>
  );
}

function Progress({ request }: { request: ProcurementRequest }) {
  return (
    <Section title="Approval progress">
      <p className="mb-3 text-sm text-muted-foreground">
        Submitted by {request.requester} · <Moment value={request.submittedAt} /> · workflow version {request.workflowVersion}
      </p>
      <ol aria-label="Approval levels" className="flex flex-col gap-3 text-sm">
        {request.steps.map((step) => (
          <li key={step.position} className="flex flex-wrap items-baseline gap-2">
            <span className="font-medium">{step.position}. {step.name}</span>
            {step.decision ? (
              <>
                <Badge tone={step.decision.decision === "APPROVED" ? "good" : "bad"}>{step.decision.decision === "APPROVED" ? "Approved" : "Rejected"}</Badge>
                <span className="text-muted-foreground">by {step.decision.by} · <Moment value={step.decision.at} /></span>
                {step.decision.comment && <span className="w-full whitespace-pre-line">{step.decision.comment}</span>}
              </>
            ) : request.status === "SUBMITTED" && request.approval?.level === step.position ? (
              <Badge tone="info">Waiting</Badge>
            ) : (
              <span className="text-muted-foreground">
                {request.status === "CANCELLED" && request.approval?.level === step.position ? "Cancelled before a decision" : "Not reached"}
              </span>
            )}
          </li>
        ))}
      </ol>
    </Section>
  );
}

function Detail({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-muted-foreground">{term}</dt>
      <dd className="whitespace-pre-line">{children}</dd>
    </div>
  );
}
