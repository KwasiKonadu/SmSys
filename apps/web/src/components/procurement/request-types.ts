export type RequestStatus = "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED" | "CANCELLED";
export type Priority = "NORMAL" | "HIGH" | "URGENT";

export interface RequestSummary {
  id: string;
  reference: string;
  status: RequestStatus;
  priority: Priority;
  reason: string;
  neededBy: string | null;
  department: { id: string; name: string } | null;
  requester: string;
  currency: string;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  cancelledAt: string | null;
  decidedAt: string | null;
  lastActivityAt: string;
  completedAt: string | null;
  /** Submitted, with nobody but the requester able to approve it. Not a status: it is still awaiting approval. */
  blocked: boolean;
  totals: { lineCount: number; estimatedLines: number; estimatedTotal: string | null };
  approval: { level: number; levels: number; levelName: string } | null;
}

export interface ApprovalStep {
  position: number;
  name: string;
  decision: { decision: "APPROVED" | "REJECTED"; by: string; at: string; comment: string | null } | null;
}

export interface HistoryEntry {
  id: string;
  at: string;
  by: string | null;
  action: string;
  level: number | null;
  levelName: string | null;
  note: string | null;
  item: string | null;
  changed: string[];
  workflowVersion: number | null;
  wasSubmitted: boolean;
}

export interface SentNotice {
  id: string;
  event: string;
  recipient: string;
  createdAt: string;
  readAt: string | null;
  channels: { channel: "IN_APP" | "EMAIL" | "SMS" | "PUSH"; status: string; skipReason: string | null; sentAt: string | null }[];
}

export interface RequestLine {
  id: string;
  itemId: string | null;
  description: string;
  unit: string;
  quantity: string;
  specifications: string | null;
  estimatedUnitCost: string | null;
  estimatedTotal: string | null;
  unavailable: string | null;
}

export interface ProcurementRequest extends RequestSummary {
  mine: boolean;
  workflowVersion: number | null;
  steps: ApprovalStep[];
  /** What the signed-in person may do to it, as the API judges. */
  actions: { approve: boolean; reject: boolean; cancel: boolean };
  /** Why it cannot be approved at present, if it cannot. */
  blockedReason: string | null;
  history: HistoryEntry[];
  cancellation: { by: string | null; at: string; reason: string | null } | null;
  lines: RequestLine[];
}

export interface OfferedItem {
  id: string;
  name: string;
  unit: string;
  description: string | null;
  category: string;
}

export type RequestOptions =
  | { eligible: false; message: string }
  | { eligible: true; departments: { id: string; name: string }[]; items: OfferedItem[]; units: string[] };

export const REQUEST_STATUS: Record<RequestStatus, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Awaiting approval",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};
export const requestTone = (status: RequestStatus) =>
  ({ DRAFT: "neutral", SUBMITTED: "info", APPROVED: "good", REJECTED: "bad", CANCELLED: "warn" } as const)[status];

/** What a person is shown: the status, or that a waiting request is stuck. */
export const statusLabel = (r: { status: RequestStatus; blocked: boolean }) => (r.blocked ? "Blocked" : REQUEST_STATUS[r.status]);
export const statusToneOf = (r: { status: RequestStatus; blocked: boolean }) => (r.blocked ? ("warn" as const) : requestTone(r.status));

export const PRIORITY: Record<Priority, string> = { NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };
