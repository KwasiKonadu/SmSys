import { Moment } from "@/components/moment";
import { CHANNEL_LABELS, REASON_LABELS, STATUS_LABELS } from "@/components/notifications/types";
import type { HistoryEntry, ProcurementRequest, SentNotice } from "@/components/procurement/request-types";
import { Section } from "@/components/ui/section";

const FIELDS: Record<string, string> = { reason: "reason", priority: "priority", neededBy: "date needed", departmentId: "department" };

/** One entry in words an ordinary member of staff would use. */
function said(h: HistoryEntry) {
  switch (h.action) {
    case "created": return "Started the request";
    case "edited": return `Changed the ${h.changed.map((f) => FIELDS[f] ?? f).join(", ") || "details"}`;
    case "line_added": return `Added ${h.item}`;
    case "line_changed": return `Changed ${h.item}`;
    case "line_removed": return `Removed ${h.item}`;
    case "submitted": return `Submitted for approval under workflow version ${h.workflowVersion}`;
    case "approved": return `Approved at level ${h.level}: ${h.levelName}`;
    case "rejected": return `Rejected at level ${h.level}: ${h.levelName}`;
    case "cancelled": return h.wasSubmitted ? "Cancelled the submitted request" : "Cancelled the draft";
    default: return h.action;
  }
}

/** Everything that has happened, oldest first. It is read from the audit log and nothing here can change it. */
export function RequestHistory({ request }: { request: ProcurementRequest }) {
  return (
    <Section title="History">
      <ol aria-label="Request history" className="flex flex-col gap-3 text-sm">
        {request.history.map((h) => (
          <li key={h.id}>
            <p><span className="font-medium">{said(h)}</span> <span className="text-muted-foreground">by {h.by ?? "the system"} · <Moment value={h.at} /></span></p>
            {h.note && <p className="whitespace-pre-line text-muted-foreground">{h.action === "approved" ? "Comment" : "Reason"}: {h.note}</p>}
          </li>
        ))}
      </ol>
    </Section>
  );
}

export function SentNotices({ items }: { items: SentNotice[] }) {
  return (
    <Section title="Notifications sent">
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No messages have been made about this request yet.</p>
      ) : (
        <div className="table-card">
          <table aria-label="Notifications sent" className="w-full text-left text-sm">
            <thead><tr><th>Message</th><th>To</th><th>Made</th><th>Read</th><th>Delivery</th></tr></thead>
            <tbody>
              {items.map((n) => (
                <tr key={n.id}>
                  <td>{n.event}</td>
                  <td>{n.recipient}</td>
                  <td><Moment value={n.createdAt} /></td>
                  <td>{n.readAt ? <Moment value={n.readAt} /> : "Not yet"}</td>
                  <td>{n.channels.map((c) => `${CHANNEL_LABELS[c.channel]}: ${STATUS_LABELS[c.status] ?? c.status}${c.skipReason ? ` (${REASON_LABELS[c.skipReason] ?? c.skipReason})` : ""}`).join("; ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
