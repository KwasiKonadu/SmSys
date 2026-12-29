import type { Stage } from "./types";

export const SCHOOL_TYPES: Record<string, string> = {
  pre_school: "Pre-school / nursery",
  primary: "Primary",
  junior_high: "Junior high",
  senior_high: "Senior high",
  basic: "Basic (primary and junior high)",
  combined: "Combined (basic and senior)",
  vocational: "Vocational / technical",
  international: "International",
  other: "Other",
};

export const OWNERSHIP_TYPES: Record<string, string> = {
  private: "Private",
  public: "Public",
  mission: "Mission / religious",
  community: "Community",
  other: "Other",
};

export const DOCUMENT_TYPES: Record<string, string> = {
  school_registration_certificate: "School registration or approval certificate",
  representative_id: "Registrant's identification",
  business_registration: "Business or organisation registration",
  proof_of_address: "Proof of school address",
  authorization_letter: "Letter authorising the registrant to act for the school",
  other: "Other supporting document",
};

export const IDENTIFIER_SCHEMES: Record<string, string> = {
  "gh.ges": "Ghana Education Service registration number",
  "gh.registrar_general": "Registrar General business number",
  "gh.tin": "Ghana Revenue Authority TIN",
  other: "Other registration number",
};

export const STAGES: Record<Stage, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Submitted",
  IN_REVIEW: "In review",
  RETURNED: "Returned for correction",
  REJECTED: "Rejected",
  APPROVED: "Approved",
  SETUP_IN_PROGRESS: "Setup in progress",
  OPERATIONAL: "Operational",
  SUSPENDED: "Suspended",
};

export const stageTone = (stage: Stage) =>
  ({
    DRAFT: "neutral",
    SUBMITTED: "info",
    IN_REVIEW: "info",
    RETURNED: "warn",
    REJECTED: "bad",
    APPROVED: "good",
    SETUP_IN_PROGRESS: "good",
    OPERATIONAL: "good",
    SUSPENDED: "bad",
  })[stage] as "neutral" | "info" | "warn" | "bad" | "good";

/** What a "missing" key from the API means to a person. */
export function missingLabel(key: string): string {
  if (key === "identifiers.rejected") return "A registration number was marked not valid";
  if (key === "identifiers") return "A registration number, or the reason the school has none";
  if (key.startsWith("identifiers.")) return `A registration number type that does not apply to this country (${key.slice(12)})`;
  if (key.startsWith("documents.")) return `Document: ${DOCUMENT_TYPES[key.slice(10)] ?? key.slice(10)}`;
  const labels: Record<string, string> = {
    name: "School name", schoolType: "School type", ownershipType: "Ownership", countryCode: "Country",
    region: "Region", district: "District", addressLine: "Address", schoolPhone: "School phone",
    registrantName: "Your name", registrantEmail: "Your email", registrantPhone: "Your phone",
    registrantRole: "Your role at the school", adminName: "Administrator's name", adminEmail: "Administrator's email",
    status: "The registration must be in review",
  };
  return labels[key] ?? key;
}

export const EVENT_LABELS: Record<string, string> = {
  REGISTRATION_CREATED: "Registration started",
  REGISTRATION_UPDATED: "Details changed",
  REGISTRATION_SUBMITTED: "Submitted for verification",
  REGISTRATION_REVIEW_STARTED: "Review started",
  REGISTRATION_IDENTIFIER_VERIFIED: "Identifier checked",
  REGISTRATION_RETURNED: "Returned for correction",
  REGISTRATION_APPROVED: "Approved",
  REGISTRATION_REJECTED: "Rejected",
  DOCUMENT_UPLOADED: "Document uploaded",
  DOCUMENT_REVIEWED: "Document reviewed",
  DOCUMENT_REMOVED: "Document removed",
  PRIMARY_ADMIN_APPOINTED: "Primary administrator appointed",
  PRIMARY_ADMIN_ACCEPTED: "Primary administrator took up the school",
  SCHOOL_STATUS_CHANGED: "School status changed",
  SCHOOL_MEMBERSHIP_CHANGED: "Access to the school changed",
  ACCOUNT_CREATED: "Account created",
  ADMIN_TRANSFER_INITIATED: "Primary administrator transfer started",
  ADMIN_TRANSFER_ACCEPTED: "Primary administrator changed",
  ADMIN_TRANSFER_DECLINED: "Primary administrator transfer declined",
  ADMIN_TRANSFER_CANCELLED: "Primary administrator transfer cancelled",
  ADMIN_TRANSFER_EXPIRED: "Primary administrator transfer expired",
};

/** A moment as text. Without a school's time zone it is shown in UTC and labelled, never in the server's or browser's. */
export const formatDate = (value: string | null, timeZone?: string) =>
  value ? `${new Date(value).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: timeZone ?? "UTC" })}${timeZone ? "" : " UTC"}` : "—";

export const formatSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** A calendar date (`2026-09-01`) shown without any time-zone shift. */
export const dateOnly = (value: string) =>
  new Date(`${value}T00:00:00Z`).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });

export const YEAR_STATUS: Record<string, string> = {
  DRAFT: "Draft",
  UPCOMING: "Upcoming",
  ACTIVE: "Active",
  COMPLETED: "Completed",
  ARCHIVED: "Archived",
};

export const yearTone = (status: string) =>
  ({ DRAFT: "neutral", UPCOMING: "info", ACTIVE: "good", COMPLETED: "neutral", ARCHIVED: "neutral" })[status] as
    | "neutral"
    | "info"
    | "good";

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const YEAR_NAMING: Record<string, string> = {
  SPAN: "Across two calendar years (2026/2027)",
  START: "By its starting year (2026)",
  CUSTOM: "I name each year myself",
};

/** The default name for a year, following the school's naming choice. */
export function suggestYearName(naming: string, startDate: string, endDate: string) {
  const [a, b] = [startDate.slice(0, 4), endDate.slice(0, 4)];
  if (!/^\d{4}$/.test(a) || !/^\d{4}$/.test(b)) return "";
  if (naming === "START") return a;
  if (naming === "SPAN") return a === b ? a : `${a}/${b}`;
  return "";
}

/** A short sentence for an entry of the configuration history. */
export function describeConfigEvent(event: { type: string; metadata: Record<string, unknown> | null }) {
  const m = event.metadata ?? {};
  const name = typeof m.name === "string" ? m.name : "";
  const action = typeof m.action === "string" ? m.action.replaceAll("_", " ") : "changed";
  switch (event.type) {
    case "SCHOOL_PROFILE_UPDATED": {
      const fields = m.changes && typeof m.changes === "object" ? Object.keys(m.changes) : [];
      return `School settings ${action}${fields.length ? `: ${fields.join(", ")}` : ""}`;
    }
    case "ACADEMIC_YEAR_CHANGED":
      return `Academic year ${name} ${action}`;
    case "ACADEMIC_PERIOD_CHANGED":
      return `Period ${name} ${action}${typeof m.academicYear === "string" ? ` (${m.academicYear})` : ""}`;
    case "PROCUREMENT_CATALOGUE_CHANGED":
      return `${typeof m.categoryId === "string" && !m.itemId ? "Catalogue category" : "Catalogue item"} ${name}: ${action.replace(/^(category|item) /, "")}`;
    case "PROCUREMENT_WORKFLOW_CHANGED":
      return `Procurement approval workflow version ${typeof m.version === "number" ? m.version : ""}: ${action}`;
    case "STRUCTURE_CHANGED":
      return `Structure: ${name} ${action}`;
    case "SUBJECT_CHANGED":
      return `Subject ${name} ${action}`;
    case "SCHOOL_STATUS_CHANGED":
      return `School moved from ${String(m.from ?? "").replaceAll("_", " ").toLowerCase()} to ${String(m.to ?? "").replaceAll("_", " ").toLowerCase()}`;
    default:
      return event.type;
  }
}

export const STAFF_STATUS: Record<string, string> = { ACTIVE: "Active", INACTIVE: "Inactive", LEFT: "Left", ARCHIVED: "Archived" };
export const staffTone = (status: string) => (status === "ACTIVE" ? "good" : status === "INACTIVE" ? "warn" : "neutral") as "good" | "warn" | "neutral";
export const STAFF_TYPE: Record<string, string> = { TEACHING: "Teaching", NON_TEACHING: "Non-teaching" };
export const GENDERS: Record<string, string> = { FEMALE: "Female", MALE: "Male", OTHER: "Other" };

/** A short sentence for an entry of the staff history. */
export function describeStaffEvent(event: { type: string; metadata: Record<string, unknown> | null }) {
  const m = event.metadata ?? {};
  const name = typeof m.name === "string" ? m.name : "";
  const action = typeof m.action === "string" ? m.action.replaceAll("_", " ") : "changed";
  switch (event.type) {
    case "STAFF_CHANGED": {
      const fields = Array.isArray(m.fields) ? ` (${m.fields.join(", ")})` : "";
      if (m.action === "status_changed" || m.action === "archived" || m.action === "restored") {
        return `${name} ${action}: ${String(m.from ?? "").toLowerCase()} to ${String(m.to ?? "").toLowerCase()}`;
      }
      return `${name} ${action}${fields}`.trim();
    }
    case "STAFF_DEPARTMENT_CHANGED":
      return `${name}${typeof m.department === "string" ? ` · ${m.department}` : ""} ${action}`.trim();
    case "STAFF_DOCUMENT_CHANGED":
      return `Document ${typeof m.title === "string" ? m.title : ""} ${action}`.replace("  ", " ");
    case "TEACHING_ASSIGNMENT_CHANGED":
      return `${name} ${action}${typeof m.target === "string" ? `: ${m.target}` : ""}${typeof m.academicYear === "string" ? ` (${m.academicYear})` : ""}`;
    default:
      return event.type;
  }
}

export const STUDENT_STATUS: Record<string, string> = {
  DRAFT: "Draft", ACTIVE: "Active", INACTIVE: "Inactive", GRADUATED: "Graduated", WITHDRAWN: "Withdrawn", TRANSFERRED: "Transferred", ARCHIVED: "Archived",
};
export const studentTone = (status: string) => (status === "ACTIVE" ? "good" : status === "DRAFT" || status === "INACTIVE" ? "warn" : "neutral") as "good" | "warn" | "neutral";
export const ENROLLMENT_STATUS: Record<string, string> = {
  ACTIVE: "Enrolled", PROMOTED: "Promoted", REPEATED: "Repeated", GRADUATED: "Graduated", WITHDRAWN: "Withdrawn", TRANSFERRED: "Transferred out",
};
export const OUTCOME_LABEL: Record<string, string> = {
  PROMOTE: "Promote", REPEAT: "Repeat", TRANSFER: "Transfer to another school", WITHDRAW: "Withdraw", GRADUATE: "Graduate / complete",
};
export const RELATIONSHIP_TYPE: Record<string, string> = { PARENT: "Parent", GUARDIAN: "Guardian", OTHER: "Other" };
export const RESPONSIBILITIES = [
  ["isPrimaryContact", "Primary contact"],
  ["isEmergencyContact", "Emergency contact"],
  ["hasFinancialResponsibility", "Financial responsibility"],
  ["canCollectStudent", "May collect the student"],
  ["hasEducationalResponsibility", "Educational responsibility"],
] as const;
export const TRANSITION_LABEL: Record<string, string> = {
  ENROLLED: "Enrolled", PLACEMENT_CHANGED: "Changed class", PROMOTED: "Promoted", REPEATED: "Repeated", GRADUATED: "Graduated", WITHDRAWN: "Withdrawn", TRANSFERRED: "Transferred out",
};

/** A short sentence for an entry of the student history. */
export function describeStudentEvent(event: { type: string; metadata: Record<string, unknown> | null }) {
  const m = event.metadata ?? {};
  const name = typeof m.name === "string" ? m.name : "";
  const action = typeof m.action === "string" ? m.action.replaceAll("_", " ") : "changed";
  const fields = Array.isArray(m.fields) ? ` (${m.fields.join(", ")})` : "";
  switch (event.type) {
    case "STUDENT_CHANGED":
      return m.from && m.to ? `${name} ${action}: ${String(m.from).toLowerCase()} to ${String(m.to).toLowerCase()}` : `${name} ${action}${fields}`.trim();
    case "STUDENT_GUARDIAN_CHANGED":
      return `Guardian ${name} ${action}`.trim();
    case "STUDENT_DOCUMENT_CHANGED":
      return `Document ${typeof m.title === "string" ? m.title : ""} ${action}`.replace("  ", " ");
    case "STUDENT_ENROLLMENT_CHANGED":
      return `${name} ${action}${typeof m.unit === "string" ? `: ${m.unit}` : ""}${typeof m.academicYear === "string" ? ` (${m.academicYear})` : ""}`;
    case "STUDENT_PROGRESSION":
      return `Progression of ${String(m.students ?? "")} student(s) from ${String(m.sourceYear ?? "")}${m.targetYear ? ` to ${String(m.targetYear)}` : ""}`;
    default:
      return event.type;
  }
}

// --- Student fees ---

export const PAYMENT_STATUS: Record<string, string> = {
  UNPAID: "Unpaid", PARTIALLY_PAID: "Partly paid", PAID: "Paid in full", REVERSED: "Payments reversed", SUPERSEDED: "Replaced by a correction",
};
export const paymentTone = (status: string) =>
  ({ PAID: "good", PARTIALLY_PAID: "info", UNPAID: "warn", REVERSED: "bad", SUPERSEDED: "neutral" })[status] as "good" | "info" | "warn" | "bad" | "neutral";

/** An amount kept as text by the API, shown with its currency and thousands separators; never converted to a float. */
export function formatMoney(amount: string, currency: string) {
  const [whole, cents = "00"] = amount.split(".");
  return `${currency} ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${cents.padEnd(2, "0")}`;
}

export const FEE_EVENT: Record<string, string> = {
  FEE_CONFIGURATION_CHANGED: "Fee configuration", FEE_ASSIGNMENT_CHANGED: "Fee assignment", FEE_PAYMENT_RECORDED: "Payment recorded",
  FEE_RECEIPT_ISSUED: "Receipt issued", FEE_PAYMENT_REVERSED: "Payment reversed", FEE_EXPORTED: "Export",
};

/** Exact money arithmetic for display: whole minor units as BigInt, never a float. */
export const toCents = (amount: string) => {
  const [whole, frac = ""] = amount.split(".");
  return BigInt(whole) * BigInt(100) + BigInt(frac.padEnd(2, "0").slice(0, 2));
};
export const fromCents = (cents: bigint) => `${cents / BigInt(100)}.${String(cents % BigInt(100)).padStart(2, "0")}`;

export const REGISTER_STATE: Record<string, string> = { DRAFT: "Draft", INCOMPLETE: "Incomplete", SUBMITTED: "Submitted", REOPENED: "Reopened" };
export const registerTone = (state: string): "neutral" | "info" | "good" | "warn" | "bad" =>
  state === "SUBMITTED" ? "good" : state === "REOPENED" ? "warn" : state === "INCOMPLETE" ? "info" : "neutral";
export const COUNTS_AS: Record<string, string> = { PRESENT: "Counts as present", ABSENT: "Counts as absent", EXCLUDED: "Not counted" };
export const countsTone = (value: string | null | undefined): "neutral" | "info" | "good" | "warn" | "bad" =>
  value === "PRESENT" ? "good" : value === "ABSENT" ? "bad" : value === "EXCLUDED" ? "info" : "neutral";

// --- Examinations ---

export const EXAM_STATUS = { DRAFT: "Draft", ACTIVE: "Open for scores", CLOSED: "Closed" } as const;
export const examTone = (status: keyof typeof EXAM_STATUS) => ({ DRAFT: "neutral", ACTIVE: "good", CLOSED: "info" })[status] as "neutral" | "good" | "info";
export const RESULT_STATUS = { INCOMPLETE: "Incomplete", CALCULATED: "Calculated (draft)", UNDER_REVIEW: "Under review", APPROVED: "Approved", FINALIZED: "Finalized" } as const;
export const resultTone = (status: keyof typeof RESULT_STATUS) => ({ INCOMPLETE: "warn", CALCULATED: "neutral", UNDER_REVIEW: "info", APPROVED: "info", FINALIZED: "good" })[status] as "warn" | "neutral" | "info" | "good";
export const ABSENT_POLICY = {
  INCOMPLETE: "Absence leaves the result incomplete",
  ZERO: "Absence counts as zero",
  EXCLUDE: "Absence is left out and the other components are re-weighted",
} as const;
export const SCORE_STATE = { ENTERED: "Score", ABSENT: "Absent", EXEMPT: "Exempt" } as const;
export const RESULT_ORDER = ["INCOMPLETE", "CALCULATED", "UNDER_REVIEW", "APPROVED", "FINALIZED"] as const;
