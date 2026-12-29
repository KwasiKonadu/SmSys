export type Channel = "IN_APP" | "EMAIL" | "SMS" | "PUSH";
export const CHANNEL_LABELS: Record<Channel, string> = { IN_APP: "In-app", EMAIL: "Email", SMS: "SMS", PUSH: "Push" };
export const STATUS_LABELS: Record<string, string> = {
  PENDING: "Waiting", PROCESSING: "Sending", SENT: "Sent", DELIVERED: "Delivered", RETRY_SCHEDULED: "Will retry", FAILED: "Failed", CANCELLED: "Cancelled", SKIPPED: "Skipped",
};
export const statusTone = (s: string) => (s === "DELIVERED" || s === "SENT" ? "good" : s === "FAILED" ? "bad" : s === "RETRY_SCHEDULED" ? "warn" : s === "PENDING" || s === "PROCESSING" ? "info" : "neutral") as "good" | "bad" | "warn" | "info" | "neutral";
export const REASON_LABELS: Record<string, string> = {
  OPTED_OUT: "The contact opted out", SCHOOL_SUSPENDED: "The school is suspended", NOT_ELIGIBLE: "No longer an eligible recipient", SUPERSEDED: "Overtaken by a later change",
  NO_ADDRESS: "No usable address or number", NO_SUBSCRIPTION: "No device registered", CHANNEL_UNAVAILABLE: "Channel not set up", NO_ACCOUNT: "No user account",
  PROVIDER_REFUSED: "The provider refused it", PROVIDER_UNAVAILABLE: "The provider was unavailable", NETWORK: "Could not reach the provider", SUBSCRIPTION_GONE: "The device is no longer registered", ABANDONED: "Interrupted repeatedly", CONTENT_EXPIRED: "Message text no longer kept",
};

export interface InboxItem { id: string; title: string; body: string; /** where to see what it is about, when the reader may */ link: string | null; category: string; school: { id: string; name: string }; createdAt: string; readAt: string | null }
export interface Inbox { items: InboxItem[]; total: number; page: number; pageSize: number; unread: number }
export interface Devices { available: boolean; publicKey: string | null; items: { id: string; label: string | null; createdAt: string }[] }
export interface DeliveryRow {
  id: string; eventType: string; eventLabel: string; channel: Channel; status: string; skipReason: string | null; recipientName: string; recipientType: string; attempts: number; createdAt: string;
  lastAttemptAt: string | null; nextAttemptAt: string | null; sentAt: string | null; deliveredAt: string | null; failureCategory: string | null; failureDetail: string | null; retryable: boolean; cancellable: boolean;
}
export interface DeliveryDetail extends DeliveryRow {
  provider: string | null; providerReference: string | null; destinationHint: string | null; content: { subject: string; body: string | null } | null;
  history: { attempt: number; finishedAt: string; outcome: string; failureCategory: string | null; detail: string | null }[];
}
export interface Stats { channels: { channel: Channel; available: boolean }[]; deliveries: { channel: Channel; status: string; count: number }[]; events: Record<string, number> }

/** The messages the system sends, and who gets them. Fixed: nothing here is set by a school. */
export const MESSAGES: { type: string; label: string; to: string; when: string }[] = [
  { type: "student.enrolled", label: "Enrolment", to: "The email given for the student, otherwise the primary guardian", when: "A student is enrolled in a class" },
  { type: "fee.payment_received", label: "Fee payment", to: "The primary guardian", when: "A payment is recorded" },
  { type: "exam.results_finalized", label: "Results are final", to: "The primary guardian and the student", when: "All of a student's results in an examination are finalized" },
  { type: "student.suspended", label: "Suspension", to: "The primary guardian and the student", when: "A student is suspended" },
  { type: "procurement.awaiting_approval", label: "Request to decide", to: "Everyone who may approve or reject it, except who asked", when: "A procurement request is submitted or reaches its next level" },
  { type: "procurement.level_approved", label: "Level approved", to: "The requester", when: "A level approves and another follows" },
  { type: "procurement.approved", label: "Request approved", to: "The requester", when: "The last level approves" },
  { type: "procurement.rejected", label: "Request rejected", to: "The requester", when: "A request is rejected" },
  { type: "procurement.cancelled", label: "Request cancelled", to: "Those asked to decide it", when: "A submitted request is cancelled" },
];
