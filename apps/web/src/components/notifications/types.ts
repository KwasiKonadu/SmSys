export type Channel = "IN_APP" | "EMAIL" | "SMS" | "PUSH";
export const CHANNEL_LABELS: Record<Channel, string> = { IN_APP: "In-app", EMAIL: "Email", SMS: "SMS", PUSH: "Push" };
export const CATEGORY_LABELS: Record<string, string> = { students: "Students", fees: "Fees", attendance: "Attendance", examinations: "Examinations", administration: "Administration" };
export const STATUS_LABELS: Record<string, string> = {
  PENDING: "Waiting", PROCESSING: "Sending", SENT: "Sent", DELIVERED: "Delivered", RETRY_SCHEDULED: "Will retry", FAILED: "Failed", CANCELLED: "Cancelled", SKIPPED: "Skipped",
};
export const statusTone = (s: string) => (s === "DELIVERED" || s === "SENT" ? "good" : s === "FAILED" ? "bad" : s === "RETRY_SCHEDULED" ? "warn" : s === "PENDING" || s === "PROCESSING" ? "info" : "neutral") as "good" | "bad" | "warn" | "info" | "neutral";
export const REASON_LABELS: Record<string, string> = {
  OPTED_OUT: "The contact opted out", SCHOOL_SUSPENDED: "The school is suspended", NOT_ELIGIBLE: "No longer an eligible recipient", SUPERSEDED: "Overtaken by a later change", RULE_CHANGED: "Turned off by the school",
  NO_ADDRESS: "No usable address or number", NO_SUBSCRIPTION: "No device registered", PREFERENCE_OFF: "Turned off by the recipient", CHANNEL_UNAVAILABLE: "Channel not set up", NO_ACCOUNT: "No user account",
  PROVIDER_REFUSED: "The provider refused it", PROVIDER_UNAVAILABLE: "The provider was unavailable", NETWORK: "Could not reach the provider", SUBSCRIPTION_GONE: "The device is no longer registered", ABANDONED: "Interrupted repeatedly", CONTENT_EXPIRED: "Message text no longer kept",
};
export const AUDIENCE_LABELS: Record<string, string> = { GUARDIANS: "Guardians", STUDENT: "The student", CLASS_TEACHERS: "Teachers of the class", ROLE: "Members with a role", GROUP: "A recipient group", USERS: "Named members" };

export interface InboxItem { id: string; title: string; body: string; category: string; school: { id: string; name: string }; createdAt: string; readAt: string | null }
export interface Inbox { items: InboxItem[]; total: number; page: number; pageSize: number; unread: number }
export interface Preferences { categories: string[]; channels: { channel: Channel; available: boolean }[]; preferences: { category: string; channel: Channel; enabled: boolean }[]; contactOptOuts: ("EMAIL" | "SMS")[] }
export interface Devices { available: boolean; publicKey: string | null; items: { id: string; label: string | null; createdAt: string }[] }
export interface Audience { type: string; filter?: "ALL" | "PRIMARY" | "FINANCIAL" | "EDUCATIONAL"; roleId?: string; groupId?: string; userIds?: string[] }
export interface Rule { enabled: boolean; channels: Channel[]; audiences: Audience[]; batchMinutes: number | null }
export interface CatalogueEvent { type: string; label: string; category: string; audiences: string[]; variables: string[]; mandatory: boolean; defaults: { subject: string; body: string }; rule: Rule }
export interface Catalogue { channels: { channel: Channel; available: boolean }[]; events: CatalogueEvent[] }
export interface Targets { roles: { id: string; name: string }[]; groups: { id: string; name: string; userIds: string[] }[]; members: { userId: string; name: string }[] }
export interface Template { id: string; eventType: string; channel: Channel; name: string; active: boolean; version: number; subject: string; body: string; history: { version: number; subject: string; body: string; createdAt: string }[] }
export interface DeliveryRow {
  id: string; eventType: string; eventLabel: string; channel: Channel; status: string; skipReason: string | null; recipientName: string; recipientType: string; attempts: number; createdAt: string;
  lastAttemptAt: string | null; nextAttemptAt: string | null; sentAt: string | null; deliveredAt: string | null; failureCategory: string | null; failureDetail: string | null; retryable: boolean; cancellable: boolean;
}
export interface DeliveryDetail extends DeliveryRow {
  provider: string | null; providerReference: string | null; destinationHint: string | null; templateVersion: number | null; content: { subject: string; body: string | null } | null;
  history: { attempt: number; finishedAt: string; outcome: string; failureCategory: string | null; detail: string | null }[];
}
export interface Stats { channels: { channel: Channel; available: boolean }[]; deliveries: { channel: Channel; status: string; count: number }[]; events: Record<string, number> }

export type PreferenceSource = "ADMINISTRATOR" | "UNSUBSCRIBE_LINK" | "SMS_REPLY";
export const SOURCE_LABELS: Record<PreferenceSource, string> = { ADMINISTRATOR: "recorded by the school", UNSUBSCRIBE_LINK: "unsubscribe link", SMS_REPLY: "SMS reply" };
export interface ContactChannel { address: string | null; allowed: boolean; source: PreferenceSource | null; updatedAt: string | null }
export interface Contact { id: string; subjectType: "PERSON" | "STAFF"; name: string; roles: string[]; channels: Record<"EMAIL" | "SMS", ContactChannel> }
export interface PreferenceChange { channel: "EMAIL" | "SMS"; allowed: boolean; source: PreferenceSource; actor: string | null; note: string | null; at: string }
